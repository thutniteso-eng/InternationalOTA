import { assertSupportedCurrency, getCurrencyExponent } from './currencies.ts';

export type MoneyInputParseErrorCode = 'empty' | 'fractional' | 'invalid';

export type ParseFormattedMoneyResult =
  | { readonly ok: true; readonly amountMinor: bigint }
  | { readonly ok: false; readonly error: MoneyInputParseErrorCode };

const PLAIN_DIGITS_REGEX = /^\d+$/;
const DOT_GROUPED_INT_REGEX = /^\d{1,3}(\.\d{3})+$/;
const COMMA_GROUPED_INT_REGEX = /^\d{1,3}(,\d{3})+$/;

/**
 * Parses human-entered currency strings into exact integer minor units (`bigint`) without `parseFloat`.
 * Supports `"1.250.000"` (vi) and `"1,250,000"` (en) for integer VND/zero-exponent currencies,
 * and exact integer-scaled decimal strings when exponent > 0.
 */
export function parseFormattedMoneyInput(raw: string, currency: string): ParseFormattedMoneyResult {
  assertSupportedCurrency(currency);
  const exponent = getCurrencyExponent(currency);
  const cleaned = raw.trim().replace(/[\s\u00a0]+/g, '');
  if (!cleaned) {
    return { ok: false, error: 'empty' };
  }

  if (cleaned.startsWith('-') || /[eE+]/.test(cleaned)) {
    return { ok: false, error: 'invalid' };
  }

  if (exponent === 0) {
    if (PLAIN_DIGITS_REGEX.test(cleaned)) {
      return { ok: true, amountMinor: BigInt(cleaned) };
    }
    if (DOT_GROUPED_INT_REGEX.test(cleaned)) {
      return { ok: true, amountMinor: BigInt(cleaned.replace(/\./g, '')) };
    }
    if (COMMA_GROUPED_INT_REGEX.test(cleaned)) {
      return { ok: true, amountMinor: BigInt(cleaned.replace(/,/g, '')) };
    }
    if (
      /^\d+(?:[.,]\d+)$/.test(cleaned) ||
      /^\d{1,3}(?:,\d{3})+\.\d+$/.test(cleaned) ||
      /^\d{1,3}(?:\.\d{3})+,\d+$/.test(cleaned)
    ) {
      return { ok: false, error: 'fractional' };
    }
    return { ok: false, error: 'invalid' };
  }

  // Minor-unit > 0 currencies (e.g. USD/EUR with exponent 2) using exact string scaling only.
  const dotMatch = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(cleaned);
  const commaDecMatch = /^(\d+|\d{1,3}(?:\.\d{3})+),(\d+)$/.exec(cleaned);
  const match = dotMatch ?? commaDecMatch;
  if (!match) {
    return { ok: false, error: 'invalid' };
  }
  const intDigits = match[1]!.replace(/[.,]/g, '');
  const fracDigits = match[2] ?? '';
  if (fracDigits.length > exponent) {
    return { ok: false, error: 'fractional' };
  }
  const paddedFrac = fracDigits.padEnd(exponent, '0');
  return { ok: true, amountMinor: BigInt(`${intDigits}${paddedFrac}`) };
}
