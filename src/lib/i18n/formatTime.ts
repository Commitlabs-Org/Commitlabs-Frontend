/**
 * Locale-aware time formatters, replacing the hand-built strings in
 * `src/lib/soroban/read.ts`.
 *
 * - `formatRelativeTime` uses `Intl.RelativeTimeFormat`.
 * - `formatAbsoluteTime` uses `Intl.DateTimeFormat`.
 *
 * Both are pure functions (no hooks) and work in any environment that
 * supports the Intl APIs (all modern browsers and Node ≥ 13).
 */

const MINUTE = 60;
const HOUR = 3_600;
const DAY = 86_400;
const MONTH = 30 * DAY;

/**
 * Returns a locale-aware relative time string for a Unix timestamp given
 * in seconds.  Positive differences (timestamp in the future) are supported.
 *
 * Falls back to `'en'` when `locale` is omitted.
 */
export function formatRelativeTime(
  timestampSeconds: bigint | number,
  nowMs = Date.now(),
  locale = 'en',
): string {
  const tsMs =
    typeof timestampSeconds === 'bigint'
      ? Number(timestampSeconds) * 1000
      : timestampSeconds * 1000;

  const diffSec = Math.round((tsMs - nowMs) / 1000);

  let formatter: Intl.RelativeTimeFormat;
  try {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  } catch {
    formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  }

  const absSeconds = Math.abs(diffSec);

  if (absSeconds < MINUTE) {
    return formatter.format(diffSec, 'second');
  }
  if (absSeconds < HOUR) {
    return formatter.format(Math.round(diffSec / MINUTE), 'minute');
  }
  if (absSeconds < DAY) {
    return formatter.format(Math.round(diffSec / HOUR), 'hour');
  }
  if (absSeconds < MONTH) {
    return formatter.format(Math.round(diffSec / DAY), 'day');
  }
  return formatter.format(Math.round(diffSec / MONTH), 'month');
}

/**
 * Returns a locale-aware absolute date+time string for a Unix timestamp
 * given in seconds.  Returns `'Not set'` for falsy / zero values.
 */
export function formatAbsoluteTime(
  timestampSeconds: bigint | number,
  locale = 'en',
): string {
  if (!timestampSeconds || timestampSeconds === 0n || timestampSeconds === 0) {
    return 'Not set';
  }

  const date = new Date(Number(timestampSeconds) * 1000);

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'UTC',
      timeZoneName: 'short',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'UTC',
      timeZoneName: 'short',
    });
  }

  return formatter.format(date);
}
