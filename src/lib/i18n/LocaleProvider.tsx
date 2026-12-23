'use client';

/**
 * LocaleProvider
 *
 * - On the server and during the first client render it uses `'en'` so
 *   hydration never mismatches.
 * - After mount it reads the stored override and `navigator.languages`,
 *   then switches to the resolved locale.  The switch happens in a
 *   `useEffect` so it is invisible to SSR.
 */

import { createContext, useContext, useEffect, useState } from 'react';
import { readRaw, subscribeStorage, writeRaw } from '@/lib/storage';
import {
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  resolveLocale,
  type SupportedLocale,
} from './locale';

interface LocaleContextValue {
  locale: SupportedLocale;
  setLocale: (locale: SupportedLocale) => void;
  supportedLocales: readonly SupportedLocale[];
}

const LocaleContext = createContext<LocaleContextValue>({
  locale: 'en',
  setLocale: () => {},
  supportedLocales: SUPPORTED_LOCALES,
});

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  // Always start with 'en' so SSR and first paint agree.
  const [locale, setLocaleState] = useState<SupportedLocale>('en');

  // After mount, resolve the real locale from storage + navigator.
  useEffect(() => {
    const sync = () => {
      setLocaleState(resolveLocale(readRaw(LOCALE_STORAGE_KEY)));
    };
    sync();
    return subscribeStorage(LOCALE_STORAGE_KEY, sync);
  }, []);

  function setLocale(next: SupportedLocale) {
    writeRaw(LOCALE_STORAGE_KEY, next);
    setLocaleState(next);
  }

  return (
    <LocaleContext.Provider value={{ locale, setLocale, supportedLocales: SUPPORTED_LOCALES }}>
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}
