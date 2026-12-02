import { createHmac, timingSafeEqual } from 'node:crypto';
import { createMoney, type CurrencyCode, multiplyByInt } from '@internationalota/money';
import { toLocalDateTime } from '@internationalota/time';

export const VNPAY_VERSION = '2.1.0';
export const VNPAY_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const VNPAY_MAX_TXN_REF_LEN = 34;
export const VNPAY_MAX_ORDER_INFO_LEN = 255;
export const VNPAY_DEFAULT_EXPIRE_MINUTES = 15;

export interface VnpaySignedQueryResult {
  readonly hashData: string;
  readonly secureHash: string;
  readonly queryString: string;
}

/**
 * Form-encodes strings per VNPay 2.1.0 Node/PHP convention (spaces -> `+`).
 */
export function vnpayFormEncode(value: string): string {
  return encodeURIComponent(value).replace(/%20/g, '+');
}

/**
 * Converts a UUID attempt ID into a deterministic alphanumeric VNPay TxnRef (<= 34 chars).
 */
export function attemptIdToVnpTxnRef(attemptId: string): string {
  const clean = attemptId.replace(/[^A-Za-z0-9]/g, '');
  if (!clean || clean.length > VNPAY_MAX_TXN_REF_LEN) {
    throw new Error(`Invalid attemptId for vnp_TxnRef: "${attemptId}"`);
  }
  return clean;
}

/**
 * Strips Vietnamese diacritics and non-printable/non-ASCII chars for `vnp_OrderInfo`.
 */
export function stripVietnameseToAscii(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, (ch) => (ch === 'đ' ? 'd' : 'D'))
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Builds canonical ASCII `vnp_OrderInfo` strictly restricted to `[A-Za-z0-9 .,:#_-]`
 * so Node `encodeURIComponent` and PHP `urlencode` produce identical VNPay signatures.
 */
export function buildVnpayOrderInfo(bookingReference: string, tourTitle?: string | null): string {
  const refPart = stripVietnameseToAscii(bookingReference);
  const titlePart = tourTitle ? stripVietnameseToAscii(tourTitle) : '';
  const raw = titlePart ? `Thanh toan ${refPart} - ${titlePart}` : `Thanh toan ${refPart}`;
  return raw
    .replace(/[^A-Za-z0-9 .,:#_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, VNPAY_MAX_ORDER_INFO_LEN)
    .trim();
}

export function sanitizeVnpayIpAddr(rawIp?: string | null): string {
  if (!rawIp || typeof rawIp !== 'string') {
    return '127.0.0.1';
  }
  let clean = rawIp.trim();
  if (clean.startsWith('::ffff:')) {
    clean = clean.slice('::ffff:'.length);
  }
  if (!clean || clean === '::1') {
    return '127.0.0.1';
  }
  return clean.slice(0, 45);
}

/**
 * Formats an instant into `yyyyMMddHHmmss` in GMT+7 using `@internationalota/time`.
 */
export function formatVnpayDateGmt7(date: Date): string {
  const localIso = toLocalDateTime(date.toISOString(), VNPAY_TIMEZONE);
  return localIso.slice(0, 19).replace(/[-T:]/g, '');
}

export function computeVnpayExpireDate(now: Date, holdExpiresAt?: Date): Date {
  const maxDefaultMs = now.getTime() + VNPAY_DEFAULT_EXPIRE_MINUTES * 60_000;
  const holdMs = holdExpiresAt ? holdExpiresAt.getTime() : maxDefaultMs;
  const minMs = Math.min(holdMs, maxDefaultMs);
  return new Date(Math.max(now.getTime() + 60_000, minMs));
}

/**
 * Converts VND minor units to VNPay's `× 100` integer amount via `@internationalota/money`.
 */
export function toVnpayAmount(amountMinor: bigint, currency: string): bigint {
  const trimmedCurrency = currency.trim() as CurrencyCode;
  if (trimmedCurrency !== 'VND') {
    throw new Error(`VNPay only supports VND currency (got "${currency}").`);
  }
  const base = createMoney(amountMinor, trimmedCurrency);
  return multiplyByInt(base, 100n).amountMinor;
}

export function hmacSha512Hex(secret: string, data: string): string {
  return createHmac('sha512', secret).update(Buffer.from(data, 'utf8')).digest('hex');
}

export function timingSafeEqualHex(expectedHex: string, providedHex: string): boolean {
  if (!/^[0-9a-fA-F]+$/.test(providedHex) || expectedHex.length !== providedHex.length) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Builds canonical VNPay sorted form-encoded `hashData` (excluding `vnp_SecureHash` & `vnp_SecureHashType`).
 */
export function buildVnpayHashData(
  params: Readonly<Record<string, string | number | bigint | undefined | null>>,
): string {
  const entries: Array<readonly [string, string]> = [];
  for (const [key, value] of Object.entries(params)) {
    if (!key || key === 'vnp_SecureHash' || key === 'vnp_SecureHashType') {
      continue;
    }
    if (value === undefined || value === null) {
      continue;
    }
    const strVal = String(value);
    if (strVal.length === 0) {
      continue;
    }
    entries.push([vnpayFormEncode(key), vnpayFormEncode(strVal)]);
  }

  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

export function signVnpayQueryParams(
  params: Readonly<Record<string, string | number | bigint | undefined | null>>,
  hashSecret: string,
): VnpaySignedQueryResult {
  const hashData = buildVnpayHashData(params);
  const secureHash = hmacSha512Hex(hashSecret, hashData);
  const queryString = hashData
    ? `${hashData}&vnp_SecureHash=${vnpayFormEncode(secureHash)}`
    : `vnp_SecureHash=${vnpayFormEncode(secureHash)}`;
  return {
    hashData,
    secureHash,
    queryString,
  };
}

export function flattenExpressQuery(
  rawQuery: Readonly<Record<string, unknown>>,
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawQuery)) {
    if (typeof v === 'string') {
      out[k] = v;
    } else if (v !== undefined) {
      return null;
    }
  }
  return out;
}

export function verifyVnpayQuerySignature(
  params: Readonly<Record<string, string>>,
  hashSecret: string,
): boolean {
  const provided = params['vnp_SecureHash'];
  if (!provided || !/^[0-9a-fA-F]{128}$/.test(provided)) {
    return false;
  }
  const hashData = buildVnpayHashData(params);
  if (!hashData) {
    return false;
  }
  const expected = hmacSha512Hex(hashSecret, hashData);
  return timingSafeEqualHex(expected, provided);
}

/**
 * Computes VNPay 2.1.0 `querydr` request checksum:
 * `vnp_RequestId|vnp_Version|vnp_Command|vnp_TmnCode|vnp_TxnRef|vnp_TransactionDate|vnp_CreateDate|vnp_IpAddr|vnp_OrderInfo`
 */
export function buildQueryDrRequestHashData(payload: {
  readonly vnp_RequestId: string;
  readonly vnp_Version: string;
  readonly vnp_Command: string;
  readonly vnp_TmnCode: string;
  readonly vnp_TxnRef: string;
  readonly vnp_TransactionDate: string;
  readonly vnp_CreateDate: string;
  readonly vnp_IpAddr: string;
  readonly vnp_OrderInfo: string;
}): string {
  return [
    payload.vnp_RequestId,
    payload.vnp_Version,
    payload.vnp_Command,
    payload.vnp_TmnCode,
    payload.vnp_TxnRef,
    payload.vnp_TransactionDate,
    payload.vnp_CreateDate,
    payload.vnp_IpAddr,
    payload.vnp_OrderInfo,
  ].join('|');
}

/**
 * Computes VNPay 2.1.0 `refund` request checksum:
 * `vnp_RequestId|vnp_Version|vnp_Command|vnp_TmnCode|vnp_TransactionType|vnp_TxnRef|vnp_Amount|vnp_TransactionNo|vnp_TransactionDate|vnp_CreateBy|vnp_CreateDate|vnp_IpAddr|vnp_OrderInfo`
 */
export function buildRefundRequestHashData(payload: {
  readonly vnp_RequestId: string;
  readonly vnp_Version: string;
  readonly vnp_Command: string;
  readonly vnp_TmnCode: string;
  readonly vnp_TransactionType: string;
  readonly vnp_TxnRef: string;
  readonly vnp_Amount: string | number;
  readonly vnp_TransactionNo: string;
  readonly vnp_TransactionDate: string;
  readonly vnp_CreateBy: string;
  readonly vnp_CreateDate: string;
  readonly vnp_IpAddr: string;
  readonly vnp_OrderInfo: string;
}): string {
  return [
    payload.vnp_RequestId,
    payload.vnp_Version,
    payload.vnp_Command,
    payload.vnp_TmnCode,
    payload.vnp_TransactionType,
    payload.vnp_TxnRef,
    String(payload.vnp_Amount),
    payload.vnp_TransactionNo,
    payload.vnp_TransactionDate,
    payload.vnp_CreateBy,
    payload.vnp_CreateDate,
    payload.vnp_IpAddr,
    payload.vnp_OrderInfo,
  ].join('|');
}

/**
 * Computes VNPay 2.1.0 `querydr` / `refund` response checksum:
 * `vnp_ResponseId|vnp_Command|vnp_ResponseCode|vnp_Message|vnp_TmnCode|vnp_TxnRef|vnp_Amount|vnp_BankCode|vnp_PayDate|vnp_TransactionNo|vnp_TransactionType|vnp_TransactionStatus|vnp_OrderInfo`
 */
function toPipeFieldString(val: unknown): string {
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'bigint') {
    return String(val);
  }
  return '';
}

export function buildMerchantApiResponseHashData(
  payload: Readonly<Record<string, unknown>>,
): string {
  const fields = [
    payload['vnp_ResponseId'],
    payload['vnp_Command'],
    payload['vnp_ResponseCode'],
    payload['vnp_Message'],
    payload['vnp_TmnCode'],
    payload['vnp_TxnRef'],
    payload['vnp_Amount'],
    payload['vnp_BankCode'],
    payload['vnp_PayDate'],
    payload['vnp_TransactionNo'],
    payload['vnp_TransactionType'],
    payload['vnp_TransactionStatus'],
    payload['vnp_OrderInfo'],
  ];
  const base = fields.map(toPipeFieldString).join('|');
  const promoCode = payload['vnp_PromotionCode'];
  const promoAmt = payload['vnp_PromotionAmount'];
  if (promoCode !== undefined || promoAmt !== undefined) {
    return `${base}|${toPipeFieldString(promoCode)}|${toPipeFieldString(promoAmt)}`;
  }
  return base;
}

export function verifyMerchantApiResponseSignature(
  payload: Readonly<Record<string, unknown>>,
  hashSecret: string,
): boolean {
  const provided = typeof payload['vnp_SecureHash'] === 'string' ? payload['vnp_SecureHash'] : '';
  if (!/^[0-9a-fA-F]{128}$/.test(provided)) {
    return false;
  }
  const hashData = buildMerchantApiResponseHashData(payload);
  const expected = hmacSha512Hex(hashSecret, hashData);
  return timingSafeEqualHex(expected, provided);
}
