'use client';

/**
 * `useT` — typed translation hook.
 *
 * Usage:
 *   const t = useT();
 *   t('header.nav.create')               // → "Create"
 *   t('create.field.amount.hint', { max: '100,000', asset: 'USDC' })
 *
 * TypeScript enforces that the key exists in the en catalog at compile time.
 * Unknown keys cause a type error. Variables not supplied at call-site are
 * left as `{name}` in the output (intentional — it surfaces missing vars).
 */

import { useLocale } from './LocaleProvider';
import { en, type MessageKey } from './messages/en';
import { es } from './messages/es';

type Vars = Record<string, string | number | bigint>;

const CATALOGS: Record<string, Partial<Record<string, string>>> = {
  en,
  es,
};

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    const val = vars[key];
    return val !== undefined ? String(val) : `{${key}}`;
  });
}

export function useT() {
  const { locale } = useLocale();

  function t(key: MessageKey, vars?: Vars): string {
    const catalog = CATALOGS[locale] ?? CATALOGS['en'];
    // Fallback: try the requested locale first, then en.
    const raw = (catalog[key] ?? en[key]) as string;
    return interpolate(raw, vars);
  }

  return t;
}
