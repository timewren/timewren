import {
  format as dfFormat,
  formatDistanceToNowStrict,
  isThisYear,
  isToday,
  isYesterday,
} from 'date-fns';
import { isTimeWren } from '~/features/server/server-config';
import { dateFnsLocale, dayOfMonth, formatWords, hourUnit, intlNumberLocale } from '~/lib/locale';

/** Et tal i brandets og sprogets format: "1.234,5", i TimeWren på engelsk "1,234.5". */
export function formatNumber(n: number, options?: Intl.NumberFormatOptions): string {
  return n.toLocaleString(intlNumberLocale(), options);
}

/** Tal som serveren skriver det. TimeTrack viser det råt; TimeWren følger sproget. */
export function formatRawNumber(value: number | string): string {
  const n = Number(value);
  return isTimeWren && Number.isFinite(n) ? formatNumber(n) : String(value);
}

/** Tal til et inputfelt: højst 2 decimaler og ingen tusindtalsskilletegn. */
export function formatDecimalInput(n: number): string {
  return formatNumber(n, { maximumFractionDigits: 2, useGrouping: false });
}

/** Serverens "850.00" til et inputfelt. TimeWren viser sprogets decimaltegn; cifrene bevares. */
export function localizeDecimalText(text: string): string {
  return isTimeWren && formatNumber(0.5).includes(',') ? text.replace('.', ',') : text;
}

/** Almindeligt, hårdt og smalt hårdt mellemrum: de tegn, sprogene bruger mellem tusinder. */
const GROUP_SPACE_RE = /[ \u00A0\u202F]/g;
const SPACE_GROUPED_RE = /^[+-]?\d{1,3}(?:[ \u00A0\u202F]\d{3})+(?:[.,]\d*)?$/;
/** "5/2", "5½" og "1:30": tegn, der ændrer tallets værdi, så det ikke må læses delvist. */
const FRACTION_OR_CLOCK_RE = /[/\u2044\u00BC-\u00BE\u2150-\u215E\u2189]|\d:\d/;
const LEADING_NUMBER_RE = /^[+-]?[\d.,\s]+/;
const DECIMAL_RE = /^[+-]?(?:\d+[.,]?\d*|[.,]\d+)$/;
const GROUPED_RE = /^[+-]?\d{1,3}(?:(?:\.\d{3})+(?:,\d+)?|(?:,\d{3})+(?:\.\d+)?)$/;

/**
 * Indtastet tal → tekst med punktum, klar til `Number` og API'et; `null` hvis det ikke kan læses.
 *
 * Ét komma eller punktum er altid decimaltegnet, uanset sprog: "1.5" og "1,5" er 1.5, og "1,234"
 * er 1.234. Tusindtal læses kun, når de er entydige: "1.234,50", "1,234.50" og "1.234.567".
 * Et mellemrum er kun et tusindtalsskilletegn foran præcis tre cifre: "1 234,50", men ikke "5 1".
 */
export function decimalText(input: string): string | null {
  const trimmed = input.trim();
  const text = SPACE_GROUPED_RE.test(trimmed) ? trimmed.replace(GROUP_SPACE_RE, '') : trimmed;
  if (DECIMAL_RE.test(text))
    return text.replace(',', '.');
  if (!GROUPED_RE.test(text))
    return null;
  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');
  if (comma < 0 || dot < 0)
    return text.replaceAll(/[.,]/g, '');
  return comma > dot ? text.replaceAll('.', '').replace(',', '.') : text.replaceAll(',', '');
}

/**
 * Som `decimalText`, men tåler tekst efter tallet ("5 t" → 5). `NaN` uden et læseligt tal, fx
 * "1.2.3", ved en brøk ("5 1/2", "5½") og ved et klokkeslæt ("1:30").
 */
export function parseLeadingDecimal(input: string): number {
  if (FRACTION_OR_CLOCK_RE.test(input))
    return Number.NaN;
  const number = LEADING_NUMBER_RE.exec(input.trim())?.[0] ?? '';
  return Number.parseFloat(decimalText(number) ?? '');
}

/** Er der skrevet noget, som ikke kan læses som et tal? Et tomt felt er ikke en fejl. */
export function isUnreadableNumber(input: string): boolean {
  return input.trim() !== '' && Number.isNaN(parseLeadingDecimal(input));
}

/** 7.5 → "7,5 t"; 0.25 → "0,25 t"; 8 → "8 t" */
export function formatHours(hours: number | string | null | undefined, opts: { unit?: boolean } = {}): string {
  const n = typeof hours === 'string' ? Number.parseFloat(hours) : (hours ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  const rounded = Math.round(safe * 100) / 100;
  const text = formatNumber(rounded, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return opts.unit === false ? text : `${text} ${hourUnit()}`;
}

/** 7.5 → "7:30" */
export function formatHoursClock(hours: number): string {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${m.toString().padStart(2, '0')}`;
}

/** Sekunder → "01:23:45" (timer-visning). */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map(v => v.toString().padStart(2, '0')).join(':');
}

/** 1234.5 → "1.234,50 kr." */
export function formatMoney(amount: number | string | null | undefined, opts: { decimals?: number } = {}): string {
  const n = typeof amount === 'string' ? Number.parseFloat(amount) : (amount ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  const decimals = opts.decimals ?? (Number.isInteger(safe) ? 0 : 2);
  return `${formatNumber(safe, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} kr.`;
}

/** 0.25 → "25 %" */
export function formatPercent(fraction: number): string {
  return formatPercentValue(Math.round(fraction * 100));
}

/** 25 → "25 %", i TimeWren på engelsk "25%". */
export function formatPercentValue(percent: number): string {
  const space = isTimeWren && intlNumberLocale().startsWith('en') ? '' : ' ';
  return `${formatRawNumber(percent)}${space}%`;
}

function toDate(d: Date | string | number): Date {
  return d instanceof Date ? d : new Date(d);
}

/**
 * Vi viser hellere en tankestreg end en hvid skærm. `date-fns` kaster
 * `RangeError: Invalid time value` på en `Invalid Date`, og en skærm der
 * formatterer et råt query-param eller en manglende serverdato ville så dø under
 * render — uden for enhver `ErrorState`.
 */
const NO_DATE = '—';

function readable(d: Date): boolean {
  return !Number.isNaN(d.getTime());
}

/** "6. sep." / "6. sep. 2025" (andet år) */
export function formatDateShort(d: Date | string | number): string {
  const date = toDate(d);
  if (!readable(date))
    return NO_DATE;
  return dfFormat(date, isThisYear(date) ? `${dayOfMonth()} MMM` : `${dayOfMonth()} MMM yyyy`, { locale: dateFnsLocale() });
}

/** "Lørdag 6. september" */
export function formatDateLong(d: Date | string | number): string {
  const date = toDate(d);
  if (!readable(date))
    return NO_DATE;
  const text = dfFormat(date, `EEEE ${dayOfMonth()} MMMM`, { locale: dateFnsLocale() });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "I dag" / "I går" / "6. sep." */
export function formatDateRelative(d: Date | string | number): string {
  const date = toDate(d);
  if (isToday(date))
    return formatWords().today;
  if (isYesterday(date))
    return formatWords().yesterday;
  return formatDateShort(date);
}

/** "14:05" */
export function formatTime(d: Date | string | number): string {
  const date = toDate(d);
  return readable(date) ? dfFormat(date, 'HH:mm', { locale: dateFnsLocale() }) : NO_DATE;
}

/** "for 3 minutter siden" */
export function formatAgo(d: Date | string | number): string {
  const date = toDate(d);
  if (!readable(date))
    return NO_DATE;
  return formatWords().ago(formatDistanceToNowStrict(date, { locale: dateFnsLocale() }));
}

/** yyyy-MM-dd (backendens datoformat for dagsposter) */
export function toISODate(d: Date | string | number): string {
  return dfFormat(toDate(d), 'yyyy-MM-dd');
}

const COPENHAGEN_DATE = (() => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  catch {
    return null;
  }
})();

/**
 * yyyy-MM-dd for den DANSKE kalenderdag — uanset telefonens tidszone.
 *
 * Web, uger og rapporter tæller dagen i Europe/Copenhagen. En dansk bruger på
 * rejse (fx New York kl. 20 = 02 dansk tid næste dag) ville ellers få posten
 * på den forkerte dag. Uden Intl-tidszoner falder vi tilbage til enhedens dag.
 */
export function toCopenhagenISODate(d: Date | string | number): string {
  const date = toDate(d);
  if (!COPENHAGEN_DATE || !readable(date))
    return toISODate(date);
  const parts = COPENHAGEN_DATE.formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value;
  const year = get('year');
  const month = get('month');
  const day = get('day');
  return year && month && day ? `${year}-${month}-${day}` : toISODate(date);
}

/** Uge 36 */
export function formatWeek(d: Date | string | number): string {
  const date = toDate(d);
  return readable(date) ? `${formatWords().week} ${dfFormat(date, 'I', { locale: dateFnsLocale() })}` : NO_DATE;
}

const WHITESPACE_RE = /\s+/;

/** Initialer til avatar: "Mads Holst Jensen" → "MJ" */
export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(WHITESPACE_RE).filter(Boolean);
  if (parts.length === 0)
    return '?';
  if (parts.length === 1)
    return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts.at(-1)![0]!).toUpperCase();
}
