/**
 * Locale-aware bigint amount formatter.
 *
 * Uses `Intl.NumberFormat.formatToParts` to derive the thousands separator
 * and decimal point for the target locale, then applies them to the exact
 * bigint arithmetic from `formatAmount`.  The bigint value is never
 * converted to `Number`, so precision is never lost.
 *
 * The function is a pure function (no hooks) so it can be used both inside
 * React components and in utility code.
 */

import { STELLAR_DECIMALS, type FormatOptions } from '@/lib/amount';

/**
 * Derives the decimal and group separator for `locale` using
 * `Intl.NumberFormat.formatToParts`.  Defaults to `.` / `,` when the Intl
 * API is unavailable (e.g. very old environments) or when the separators
 * cannot be identified.
 */
function getSeparators(locale: string): { decimal: string; group: string } {
  try {
    const parts = new Intl.NumberFormat(locale).formatToParts(1_234_567.89);
    let decimal = '.';
    let group = ',';
    for (const part of parts) {
      if (part.type === 'decimal') decimal = part.value;
      if (part.type === 'group') group = part.value;
    }
    return { decimal, group };
  } catch {
    return { decimal: '.', group: ',' };
  }
}

/**
 * Formats `value` (in base units) as a human-readable decimal string using
 * the separators of `locale`.
 *
 * - `value` stays as a `bigint` throughout; no float conversion.
 * - Trailing fraction zeros are trimmed.
 * - When `maxFraction` is set and the truncated result would show as "0"
 *   for a non-zero value, the string `"<smallest"` is returned (same
 *   contract as `formatAmount`).
 * - `locale` defaults to `'en'` (comma-group, dot-decimal).
 */
export function formatLocaleAmount(
  value: bigint,
  decimals = STELLAR_DECIMALS,
  { maxFraction }: FormatOptions = {},
  locale = 'en',
): string {
  const { decimal, group } = getSeparators(locale);

  const negative = value < 0n;
  const abs = negative ? -value : value;
  const digits = abs.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  let fraction = digits.slice(digits.length - decimals);

  if (maxFraction !== undefined) fraction = fraction.slice(0, Math.max(0, maxFraction));
  fraction = fraction.replace(/0+$/, '');

  // Apply locale-aware grouping (thousands separator every 3 digits).
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  const sign = negative ? '-' : '';

  if (maxFraction !== undefined && value !== 0n && grouped === '0' && fraction === '') {
    const smallest = maxFraction > 0 ? `0${decimal}${'0'.repeat(maxFraction - 1)}1` : '1';
    return `<${smallest}`;
  }

  return `${sign}${grouped}${fraction ? `${decimal}${fraction}` : ''}`;
}
