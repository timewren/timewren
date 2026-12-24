import type { Language } from './resources';

type DeviceLocale = { languageCode?: string | null };

/**
 * Startsproget, når brugeren ikke selv har valgt et i appen: det første understøttede sprog i
 * enhedens sprogliste (`getLocales()`), ellers brandets standard. TimeTrack er dansk-first;
 * TimeWren sælges internationalt og falder tilbage til engelsk.
 */
export function detectLanguage(
  locales: readonly DeviceLocale[],
  supported: readonly Language[],
  isTimeWren: boolean,
): Language {
  for (const locale of locales) {
    const code = locale.languageCode?.toLowerCase();
    const match = supported.find(language => language === code);
    if (match)
      return match;
  }
  return isTimeWren ? 'en' : 'da';
}
