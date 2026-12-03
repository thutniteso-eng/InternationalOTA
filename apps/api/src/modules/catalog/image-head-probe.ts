import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import type { ProductImageHeadCheckResult, ProductImageHeadWarningCode } from './catalog.types.js';

export const IMAGE_HEAD_TIMEOUT_MS = 5_000;
export const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export interface DnsAddressRecord {
  readonly address: string;
  readonly family: number;
}

export interface PinnedHttpsHeadRequestParams {
  readonly url: string;
  readonly hostname: string;
  readonly path: string;
  readonly port: 443;
  readonly isIpLiteral: boolean;
  readonly pinned: DnsAddressRecord;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export type PinnedHeadOutcome =
  | {
      readonly ok: true;
      readonly statusCode: number;
      readonly contentType: string;
      readonly contentLengthBytes: number | null;
    }
  | {
      readonly ok: false;
      readonly warningCode: Exclude<ProductImageHeadWarningCode, 'blocked_destination'>;
    }
  | {
      readonly ok: false;
      readonly warningCode: 'blocked_destination';
    };

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function isBlockedIpv4Uint32(ipInt: number): boolean {
  const first = (ipInt >>> 24) & 0xff;
  const second = (ipInt >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8 unspecified ("this network")
  if (first === 10) return true; // 10.0.0.0/8 private
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 private
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 private
  if (first >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

function parseIpv6GroupList(section: string): number[] | null {
  if (section.length === 0) {
    return [];
  }
  const parts = section.split(':');
  const groups: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.includes('.')) {
      if (i !== parts.length - 1) {
        return null;
      }
      const ipv4Int = parseIpv4ToUint32(part);
      if (ipv4Int === null) {
        return null;
      }
      groups.push((ipv4Int >>> 16) & 0xffff, ipv4Int & 0xffff);
      continue;
    }
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) {
      return null;
    }
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function parseIpv6Hextets(rawIp: string): readonly number[] | null {
  if (rawIp.includes('%') || !net.isIPv6(rawIp)) {
    return null;
  }
  const compressionParts = rawIp.split('::');
  if (compressionParts.length > 2) {
    return null;
  }
  if (compressionParts.length === 1) {
    const groups = parseIpv6GroupList(compressionParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseIpv6GroupList(compressionParts[0]!);
  const right = parseIpv6GroupList(compressionParts[1]!);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(rawIp: string): boolean {
  const hextets = parseIpv6Hextets(rawIp);
  if (!hextets) {
    return true; // Fail closed on unparseable or zone-scoped addresses
  }
  const [w0, w1, w2, w3, w4, w5, w6, w7] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // ::/96 (covers ::/128 unspecified, ::1/128 loopback, and deprecated IPv4-compatible)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    const mappedV4 = ((w6 << 16) | w7) >>> 0;
    return isBlockedIpv4Uint32(mappedV4);
  }
  // 64:ff9b::/96 (NAT64 well-known)
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    const embeddedV4 = ((w6 << 16) | w7) >>> 0;
    return isBlockedIpv4Uint32(embeddedV4);
  }
  // 64:ff9b:1::/48 (NAT64 local-use)
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) {
    return true;
  }
  // 100::/64 (discard-only)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) {
    return true;
  }
  // 2002::/16 (6to4 embedding IPv4 in w1:w2)
  if (w0 === 0x2002) {
    const embeddedV4 = ((w1 << 16) | w2) >>> 0;
    if (isBlockedIpv4Uint32(embeddedV4)) {
      return true;
    }
  }
  // fc00::/7 (Unique Local Addresses)
  if ((w0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 (Link-local)
  if ((w0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // fec0::/10 (Deprecated site-local)
  if ((w0 & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 (Multicast)
  if ((w0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

/**
 * Returns `true` when an IP address belongs to loopback, private, link-local, ULA, CGNAT,
 * unspecified, multicast, reserved, or unparseable address space (fail closed).
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const trimmed = rawIp.trim();
  const ipv4Int = parseIpv4ToUint32(trimmed);
  if (ipv4Int !== null) {
    return isBlockedIpv4Uint32(ipv4Int);
  }
  return isBlockedIpv6(trimmed);
}

/**
 * Performs an HTTPS `HEAD` request to a pre-validated, DNS-pinned IP on port 443 with redirects
 * disabled (`https.request` never follows 3xx responses).
 */
export function executePinnedHttpsHeadRequest(
  params: PinnedHttpsHeadRequestParams,
): Promise<PinnedHeadOutcome> {
  return new Promise<PinnedHeadOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: PinnedHeadOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    const pinnedLookup: NonNullable<https.RequestOptions['lookup']> = (
      _hostname,
      options,
      callback,
    ) => {
      const cb = typeof options === 'function' ? options : callback;
      const wantsAll = typeof options === 'object' && options !== null && options.all === true;
      // Defer callback to nextTick so caller error/socket listeners are always attached first
      process.nextTick(() => {
        if (wantsAll) {
          (
            cb as (
              err: NodeJS.ErrnoException | null,
              addresses: { address: string; family: number }[],
            ) => void
          )(null, [{ address: params.pinned.address, family: params.pinned.family }]);
          return;
        }
        (cb as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
          null,
          params.pinned.address,
          params.pinned.family,
        );
      });
    };

    try {
      const req = https.request(
        {
          protocol: 'https:',
          hostname: params.hostname,
          port: params.port,
          path: params.path,
          method: 'HEAD',
          agent: false,
          servername: params.isIpLiteral ? undefined : params.hostname,
          lookup: pinnedLookup,
          timeout: params.timeoutMs,
        },
        (res) => {
          res.resume();
          const statusCode = res.statusCode ?? 0;
          if (statusCode >= 300 && statusCode < 400) {
            req.destroy();
            finish({ ok: false, warningCode: 'redirect_not_followed' });
            return;
          }
          if (statusCode < 200 || statusCode >= 400) {
            finish({ ok: false, warningCode: 'non_2xx' });
            return;
          }

          const contentTypeRaw = res.headers['content-type'];
          const contentType =
            typeof contentTypeRaw === 'string'
              ? contentTypeRaw.split(';')[0]!.trim().toLowerCase()
              : null;
          if (!contentType || !contentType.startsWith('image/')) {
            finish({ ok: false, warningCode: 'invalid_content_type' });
            return;
          }

          const contentLengthRaw = res.headers['content-length'];
          const contentLengthBytes =
            typeof contentLengthRaw === 'string' && /^\d+$/.test(contentLengthRaw.trim())
              ? Number.parseInt(contentLengthRaw.trim(), 10)
              : null;
          if (contentLengthBytes !== null && contentLengthBytes > params.maxBytes) {
            finish({ ok: false, warningCode: 'too_large' });
            return;
          }

          finish({
            ok: true,
            statusCode,
            contentType,
            contentLengthBytes,
          });
        },
      );

      req.on('socket', (socket) => {
        socket.on('connect', () => {
          if (socket.remoteAddress && isBlockedIpAddress(socket.remoteAddress)) {
            socket.destroy(new Error('blocked_destination'));
          }
        });
      });

      req.on('timeout', () => {
        req.destroy(new Error('head_timeout'));
      });

      req.on('error', (err) => {
        if (err instanceof Error && err.message === 'blocked_destination') {
          finish({ ok: false, warningCode: 'blocked_destination' });
          return;
        }
        finish({ ok: false, warningCode: 'fetch_failed' });
      });

      req.end();
    } catch {
      finish({ ok: false, warningCode: 'fetch_failed' });
    }
  });
}

/**
 * Runtime network operations object to allow deterministic offline unit/integration testing
 * without modifying production guards.
 */
export const imageHeadProbeRuntime: {
  lookupAll: (hostname: string) => Promise<readonly DnsAddressRecord[]>;
  sendHeadRequest: (params: PinnedHttpsHeadRequestParams) => Promise<PinnedHeadOutcome>;
} = {
  lookupAll: (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }),
  sendHeadRequest: executePinnedHttpsHeadRequest,
};

function blockedResult(url: string): ProductImageHeadCheckResult {
  return {
    url,
    ok: false,
    warningCode: 'blocked_destination',
  };
}

/**
 * Probes an admin-supplied HTTPS image URL with strict SSRF protections:
 * - Requires `https:` without userinfo and port `443` only
 * - Resolves DNS (`all: true`) before connecting and rejects if any IP is non-public
 * - Pins the validated IP into `node:https` custom `lookup` (plus post-connect check) to prevent DNS rebinding
 * - Disables redirects (`redirect_not_followed` on 3xx)
 * - Strips raw status codes, headers, and error details from failed/blocked probe results
 */
export async function probeImageHead(rawUrl: string): Promise<ProductImageHeadCheckResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return blockedResult(rawUrl);
  }

  if (parsed.protocol !== 'https:' || parsed.username.length > 0 || parsed.password.length > 0) {
    return blockedResult(rawUrl);
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    return blockedResult(rawUrl);
  }

  const rawHost = parsed.hostname;
  const hostname =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = hostname.toLowerCase();
  if (
    normalizedHost.length === 0 ||
    normalizedHost.includes('%') ||
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost')
  ) {
    return blockedResult(rawUrl);
  }

  const literalFamily = net.isIP(normalizedHost);
  let resolved: readonly DnsAddressRecord[];
  if (literalFamily !== 0) {
    if (isBlockedIpAddress(normalizedHost)) {
      return blockedResult(rawUrl);
    }
    resolved = [{ address: normalizedHost, family: literalFamily }];
  } else {
    try {
      resolved = await imageHeadProbeRuntime.lookupAll(normalizedHost);
    } catch {
      return {
        url: rawUrl,
        ok: false,
        warningCode: 'fetch_failed',
      };
    }
    if (resolved.length === 0) {
      return {
        url: rawUrl,
        ok: false,
        warningCode: 'fetch_failed',
      };
    }
    if (resolved.some((record) => isBlockedIpAddress(record.address))) {
      return blockedResult(rawUrl);
    }
  }

  const pinned = resolved[0]!;
  const path = `${parsed.pathname || '/'}${parsed.search}`;

  const outcome = await imageHeadProbeRuntime.sendHeadRequest({
    url: rawUrl,
    hostname: normalizedHost,
    path,
    port: 443,
    isIpLiteral: literalFamily !== 0,
    pinned,
    timeoutMs: IMAGE_HEAD_TIMEOUT_MS,
    maxBytes: MAX_IMAGE_SIZE_BYTES,
  });

  if (!outcome.ok) {
    return {
      url: rawUrl,
      ok: false,
      warningCode: outcome.warningCode,
    };
  }

  return {
    url: rawUrl,
    ok: true,
    statusCode: outcome.statusCode,
    contentType: outcome.contentType,
    contentLengthBytes: outcome.contentLengthBytes,
    warningCode: null,
    message: null,
  };
}
