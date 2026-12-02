import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { type AppEnv, resolveAppEnv } from '@internationalota/shared';

export const SETTINGS_CRYPTO_ALGO = 'aes-256-gcm';
export const SETTINGS_IV_BYTES = 12;
export const SETTINGS_AUTH_TAG_BYTES = 16;
export const SETTINGS_KEY_BYTES = 32;
export const MIN_PROVIDER_SECRET_LENGTH = 16;

const PROCESS_FALLBACK_KEY_ID = 'dev-ephemeral-k1';
let cachedProcessFallbackKey: Buffer | null = null;

export interface SettingsKeyRing {
  readonly activeKeyId: string;
  readonly keys: ReadonlyMap<string, Buffer>;
  readonly isEphemeralFallback: boolean;
}

function getProcessFallbackKey(): Buffer {
  if (!cachedProcessFallbackKey) {
    cachedProcessFallbackKey = randomBytes(SETTINGS_KEY_BYTES);
  }
  return cachedProcessFallbackKey;
}

function decodeBase64Key(keyId: string, rawBase64: unknown): Buffer {
  if (typeof rawBase64 !== 'string' || rawBase64.trim().length === 0) {
    throw new Error(`Encryption key "${keyId}" must be a non-empty base64 string.`);
  }
  const trimmed = rawBase64.trim();
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length !== SETTINGS_KEY_BYTES) {
    throw new Error(
      `Encryption key "${keyId}" must decode to exactly ${SETTINGS_KEY_BYTES} bytes (got ${decoded.length}).`,
    );
  }
  return decoded;
}

/**
 * Parses and validates `SETTINGS_ENCRYPTION_KEYS` and `SETTINGS_ACTIVE_KEY_ID`.
 *
 * - `production` / `staging`: missing or invalid env fails fast so secrets never fall back to an ephemeral key.
 * - `local` / `test`: strictly validates if provided; falls back to an ephemeral process key when unset.
 */
export function resolveSettingsKeyRing(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly appEnv?: AppEnv;
}): SettingsKeyRing {
  const env = options?.env ?? process.env;
  const appEnv = options?.appEnv ?? resolveAppEnv(env['APP_ENV'], env['NODE_ENV']);

  const rawMap = env['SETTINGS_ENCRYPTION_KEYS']?.trim();
  const activeKeyId = env['SETTINGS_ACTIVE_KEY_ID']?.trim();

  if (!rawMap) {
    if (appEnv === 'production' || appEnv === 'staging') {
      throw new Error(
        `Refusing to start in ${appEnv} (APP_ENV=${appEnv}): SETTINGS_ENCRYPTION_KEYS and SETTINGS_ACTIVE_KEY_ID are required (JSON map of keyId -> base64 32-byte keys).`,
      );
    }
    const keys = new Map<string, Buffer>([[PROCESS_FALLBACK_KEY_ID, getProcessFallbackKey()]]);
    return {
      activeKeyId: PROCESS_FALLBACK_KEY_ID,
      keys,
      isEphemeralFallback: true,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawMap);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid SETTINGS_ENCRYPTION_KEYS JSON: ${msg}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      'Invalid SETTINGS_ENCRYPTION_KEYS: expected a JSON object mapping keyId -> base64(32 bytes).',
    );
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    throw new Error('Invalid SETTINGS_ENCRYPTION_KEYS: at least one key entry is required.');
  }

  const keys = new Map<string, Buffer>();
  for (const [keyId, val] of entries) {
    const cleanId = keyId.trim();
    if (!cleanId) {
      throw new Error('Invalid SETTINGS_ENCRYPTION_KEYS: keyId cannot be empty.');
    }
    keys.set(cleanId, decodeBase64Key(cleanId, val));
  }

  if (!activeKeyId) {
    throw new Error('SETTINGS_ACTIVE_KEY_ID is required when SETTINGS_ENCRYPTION_KEYS is set.');
  }
  if (!keys.has(activeKeyId)) {
    throw new Error(
      `SETTINGS_ACTIVE_KEY_ID "${activeKeyId}" does not match any key in SETTINGS_ENCRYPTION_KEYS.`,
    );
  }

  return {
    activeKeyId,
    keys,
    isEphemeralFallback: false,
  };
}

/**
 * Encrypts a UTF-8 secret with AES-256-GCM using a fresh 12-byte random IV.
 * Binary layout stored in bytea: [IV (12B) | AuthTag (16B) | Ciphertext (>=1B)].
 */
export function encryptSecretAes256Gcm(
  plaintext: string,
  key: Buffer,
  aad?: string,
): { readonly payload: Buffer; readonly iv: Buffer } {
  if (key.length !== SETTINGS_KEY_BYTES) {
    throw new Error(`AES-256-GCM requires a ${SETTINGS_KEY_BYTES}-byte key.`);
  }
  if (plaintext.length === 0) {
    throw new Error('Cannot encrypt an empty secret.');
  }

  const iv = randomBytes(SETTINGS_IV_BYTES);
  const cipher = createCipheriv(SETTINGS_CRYPTO_ALGO, key, iv, {
    authTagLength: SETTINGS_AUTH_TAG_BYTES,
  });
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    payload: Buffer.concat([iv, authTag, ciphertext]),
    iv,
  };
}

/**
 * Decrypts a binary AES-256-GCM payload ([IV 12B | Tag 16B | Ciphertext]) using the key
 * matching `keyId`. Fails loudly on tampered ciphertext, tag, IV, or wrong key/AAD.
 */
export function decryptSecretAes256Gcm(payload: Buffer, key: Buffer, aad?: string): string {
  if (!Buffer.isBuffer(payload) || payload.length <= SETTINGS_IV_BYTES + SETTINGS_AUTH_TAG_BYTES) {
    throw new Error('Encrypted secret payload is missing or truncated.');
  }
  if (key.length !== SETTINGS_KEY_BYTES) {
    throw new Error(`AES-256-GCM requires a ${SETTINGS_KEY_BYTES}-byte key.`);
  }

  const iv = payload.subarray(0, SETTINGS_IV_BYTES);
  const authTag = payload.subarray(SETTINGS_IV_BYTES, SETTINGS_IV_BYTES + SETTINGS_AUTH_TAG_BYTES);
  const ciphertext = payload.subarray(SETTINGS_IV_BYTES + SETTINGS_AUTH_TAG_BYTES);

  const decipher = createDecipheriv(SETTINGS_CRYPTO_ALGO, key, iv, {
    authTagLength: SETTINGS_AUTH_TAG_BYTES,
  });
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(authTag);

  const plaintextBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintextBuf.toString('utf8');
}

export function extractSecretLast4(secret: string): string | null {
  const trimmed = secret.trim();
  if (trimmed.length < MIN_PROVIDER_SECRET_LENGTH) {
    return null;
  }
  return trimmed.slice(-4);
}
