/**
 * Public API for the i18n module. Import from here, not from sub-modules.
 */
export { LocaleProvider, useLocale } from './LocaleProvider';
export { useT } from './useT';
export { formatLocaleAmount } from './formatLocaleAmount';
export { formatRelativeTime, formatAbsoluteTime } from './formatTime';
export type { MessageKey } from './messages/en';
export { LOCALE_STORAGE_KEY } from './locale';
