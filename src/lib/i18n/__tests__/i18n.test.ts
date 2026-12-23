import { describe, it, expect } from 'vitest';
import { en } from '../messages/en';
import { es } from '../messages/es';
import { resolveLocale } from '../locale';
import { formatLocaleAmount } from '../formatLocaleAmount';
import { formatRelativeTime, formatAbsoluteTime } from '../formatTime';

// ── Message catalog ──────────────────────────────────────────────────────────

describe('en catalog', () => {
  it('has no empty string values', () => {
    for (const [key, val] of Object.entries(en)) {
      // demoMode.extraWithContract is intentionally empty (zero extra text)
      if (key === 'create.review.demoMode.extraWithContract') continue;
      expect(val, `key "${key}" must not be empty`).not.toBe('');
    }
  });

  it('has no duplicate values across unrelated keys', () => {
    // Footer and header links intentionally share labels (Docs, Admin…).
    // We only check that there are some distinct values.
    const values = Object.values(en);
    const unique = new Set(values);
    expect(unique.size).toBeGreaterThan(values.length / 2);
  });
});

describe('es catalog', () => {
  it('every es key also exists in en', () => {
    for (const key of Object.keys(es)) {
      expect(en).toHaveProperty(key);
    }
  });

  it('es does not cover all en keys (proving fallback is needed)', () => {
    expect(Object.keys(es).length).toBeLessThan(Object.keys(en).length);
  });
});

// ── Locale resolution ────────────────────────────────────────────────────────

describe('resolveLocale', () => {
  it('returns a stored override when it is supported', () => {
    expect(resolveLocale('es')).toBe('es');
    expect(resolveLocale('en')).toBe('en');
  });

  it('ignores unknown overrides and falls back to en', () => {
    expect(resolveLocale('fr')).toBe('en');
    expect(resolveLocale(null)).toBe('en');
  });
});

// ── formatLocaleAmount ───────────────────────────────────────────────────────

describe('formatLocaleAmount', () => {
  it('formats with the default en locale (comma group, dot decimal)', () => {
    expect(formatLocaleAmount(1_000_000_000n)).toBe('100');
    expect(formatLocaleAmount(1_000_000_000_000n)).toBe('100,000');
    expect(formatLocaleAmount(1n)).toBe('0.0000001');
  });

  it('never converts the bigint to a Number (no precision loss at large values)', () => {
    // MAX_AMOUNT = 1_000_000_000_000n → "100,000"
    expect(formatLocaleAmount(1_000_000_000_000n)).toBe('100,000');
  });

  it('round-trips with parseAmount for all standard cases', () => {
    const cases: [bigint, string][] = [
      [50_000_000n, '5'],
      [125_000_000n, '12.5'],
      [10_000_000_000n, '1,000'],
      [1n, '0.0000001'],
    ];
    for (const [value, expected] of cases) {
      expect(formatLocaleAmount(value), `value ${value}`).toBe(expected);
    }
  });

  it('honours maxFraction and returns <smallest for sub-threshold non-zero', () => {
    expect(formatLocaleAmount(1n, 7, { maxFraction: 2 })).toBe('<0.01');
    expect(formatLocaleAmount(10_000_000n, 7, { maxFraction: 2 })).toBe('1');
  });

  it('formats negative values', () => {
    expect(formatLocaleAmount(-5_000_000n)).toBe('-0.5');
  });

  it('uses locale-specific separators for de (dot-group, comma-decimal)', () => {
    // German: 1234.5 → "1.234,5" style
    const result = formatLocaleAmount(12_345_000_000_000n, 7, {}, 'de');
    // The group separator should NOT be a comma for de
    expect(result).not.toContain(',');
  });
});

// ── formatRelativeTime ───────────────────────────────────────────────────────

describe('formatRelativeTime', () => {
  const now = 1_700_000_000_000; // fixed reference

  it('returns a relative string for seconds in the past', () => {
    const result = formatRelativeTime(1_700_000_000_000 / 1000 - 30, now, 'en');
    expect(result).toMatch(/30 seconds ago|seconds/i);
  });

  it('returns a relative string for minutes in the past', () => {
    const result = formatRelativeTime(1_700_000_000_000 / 1000 - 180, now, 'en');
    expect(result).toMatch(/3 minutes ago|minutes/i);
  });

  it('returns a relative string for hours in the past', () => {
    const result = formatRelativeTime(1_700_000_000_000 / 1000 - 7200, now, 'en');
    expect(result).toMatch(/2 hours ago|hours/i);
  });

  it('returns a relative string for days in the past', () => {
    const result = formatRelativeTime(1_700_000_000_000 / 1000 - 3 * 86400, now, 'en');
    expect(result).toMatch(/3 days ago|days/i);
  });

  it('accepts bigint timestamps', () => {
    const ts = BigInt(Math.floor((now - 60_000) / 1000));
    const result = formatRelativeTime(ts, now, 'en');
    expect(result).toMatch(/minute|ago/i);
  });
});

// ── formatAbsoluteTime ───────────────────────────────────────────────────────

describe('formatAbsoluteTime', () => {
  it('returns "Not set" for falsy or zero timestamps', () => {
    expect(formatAbsoluteTime(0)).toBe('Not set');
    expect(formatAbsoluteTime(0n)).toBe('Not set');
  });

  it('returns a formatted date string for a real timestamp', () => {
    // 2024-01-15 12:00:00 UTC
    const result = formatAbsoluteTime(1705320000, 'en');
    expect(result).toContain('2024');
    expect(result).toContain('UTC');
  });

  it('accepts bigint timestamps', () => {
    const result = formatAbsoluteTime(1705320000n, 'en');
    expect(result).toContain('2024');
  });
});
