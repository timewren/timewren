import type { Locale } from 'date-fns';
import { da, de, enGB, es } from 'date-fns/locale';
import i18n from 'i18next';
import { isTimeWren } from '~/features/server/server-config';

/**
 * Sprogets Intl-kode og date-fns-locale til tal, datoer og sortering.
 * Dansk er kildesprog. Datoer og faste ord følger altid appens sprog. I TimeTrack beholder tal på
 * engelsk dansk format (appen er til danske freelancere); i TimeWren følger tal også sproget.
 */
type FormatLanguage = 'da' | 'en' | 'de' | 'es';

function formatLanguage(): FormatLanguage {
  const code = (i18n.language ?? 'da').slice(0, 2);
  return code === 'en' || code === 'de' || code === 'es' ? code : 'da';
}

const INTL_LOCALES: Record<FormatLanguage, string> = {
  da: 'da-DK',
  en: 'da-DK',
  de: 'de-DE',
  es: 'es-ES',
};

const INTL_DATE_LOCALES: Record<FormatLanguage, string> = { ...INTL_LOCALES, en: 'en-GB' };

const DATE_FNS_LOCALES: Record<FormatLanguage, Locale> = { da, en: enGB, de, es };

/** Intl-kode til sortering og søgning: `localeCompare` og `toLocaleLowerCase`. Tal: `intlNumberLocale`. */
export function intlLocale(): string {
  return INTL_LOCALES[formatLanguage()];
}

/** Intl-kode til tal. Bruges gennem hjælperne i `~/lib/format`, ikke direkte. */
export function intlNumberLocale(): string {
  return isTimeWren ? intlDateLocale() : intlLocale();
}

/** Intl-kode til datoer og klokkeslæt (`Intl.DateTimeFormat`). */
export function intlDateLocale(): string {
  return INTL_DATE_LOCALES[formatLanguage()];
}

/** date-fns-locale til ugedage, måneder og relative tider. */
export function dateFnsLocale(): Locale {
  return DATE_FNS_LOCALES[formatLanguage()];
}

/** Dag i måneden som date-fns-mønster: "21." på dansk og tysk, "21" på engelsk og spansk. */
export function dayOfMonth(): string {
  const lang = formatLanguage();
  return lang === 'da' || lang === 'de' ? 'd.' : 'd';
}

type Words = {
  week: string;
  today: string;
  yesterday: string;
  hourUnit: string;
  day: string;
  days: string;
  ago: (distance: string) => string;
};

const WORDS: Record<FormatLanguage, Words> = {
  da: { week: 'Uge', today: 'I dag', yesterday: 'I går', hourUnit: 't', day: 'dag', days: 'dage', ago: d => `for ${d} siden` },
  en: { week: 'Week', today: 'Today', yesterday: 'Yesterday', hourUnit: 'h', day: 'day', days: 'days', ago: d => `${d} ago` },
  de: { week: 'Woche', today: 'Heute', yesterday: 'Gestern', hourUnit: 'Std.', day: 'Tag', days: 'Tage', ago: d => `vor ${d}` },
  es: { week: 'Semana', today: 'Hoy', yesterday: 'Ayer', hourUnit: 'h', day: 'día', days: 'días', ago: d => `hace ${d}` },
};

/** De få faste ord i formaterede tekster ("Uge 36", "I dag", "2 dage", "for 3 min. siden"). */
export function formatWords(): Words {
  return WORDS[formatLanguage()];
}

/** Timeenhed pr. sprog: dansk 't', tysk 'Std.', engelsk og spansk 'h'. */
export function hourUnit(): string {
  return formatWords().hourUnit;
}
