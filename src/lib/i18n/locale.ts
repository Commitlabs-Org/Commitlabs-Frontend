/**
 * Locale resolution helpers — no React, no DOM side-effects.
 *
 * The locale is determined once per mount by `resolveLocale`, which reads
 * the user's override from localStorage (key `commitlabs-locale`), then
 * falls back to the first supported locale in `navigator.languages`, then to
 * `'en'`.  During SSR (no `window`) we always return `'en'` so the
 * server-rendered HTML matches the first client paint.
 */

export const LOCALE_STORAGE_KEY = 'commitlabs-locale';

/** All locales that have a catalog in messages/. */
export const SUPPORTED_LOCALES = ['en', 'es'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

function isSupportedLocale(value: string): value is SupportedLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Finds the best-matching supported locale for `browserLocales`.
 * Tries exact match first (e.g. "es-MX" → "es"), then language-only prefix.
 * Returns `null` when nothing matches.
 */
function matchLocale(browserLocales: readonly string[]): SupportedLocale | null {
  for (const loc of browserLocales) {
    const lang = loc.split('-')[0].toLowerCase();
    if (isSupportedLocale(lang)) return lang;
  }
  return null;
}

/**
 * Resolves the active locale.  Returns `'en'` on the server so SSR output
 * is deterministic.
 */
export function resolveLocale(storedOverride: string | null): SupportedLocale {
  if (storedOverride && isSupportedLocale(storedOverride)) return storedOverride;

  if (typeof navigator !== 'undefined') {
    const matched = matchLocale(navigator.languages ?? [navigator.language]);
    if (matched) return matched;
  }

  return 'en';
}
