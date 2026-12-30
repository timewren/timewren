import { toIntlLocale } from "@/i18n/format-locale";
import { currentSyncLocale, syncT } from "@/i18n/sync-text";
import {
  addDaysToDateStr,
  copenhagenDayStart,
  isDateStr,
  isoWeekdayOfDateStr,
  toCopenhagenDateStr,
  weekStartDateStr,
} from "@/lib/time/copenhagen";
/**
 * Danish work time compliance calculations (L68 / EU Working Time Directive).
 *
 * Covers:
 * - 48-hour weekly average rule (reference period)
 * - 11-hour daily rest requirement
 * - 24-hour weekly rest requirement
 *
 * Fravær (E11, #469, #728): godkendte hele fraværsdage gives som
 * `absenceDates` og er pr. definition hvile (ingen hvile-overtrædelse kan
 * opstå hen over en hel fraværsdag). I 48 t-gennemsnittet er fravær
 * NEUTRALT: arbejdstidslovens § 4, 2. pkt. (LBK nr. 982 af 12/08/2024) —
 * "Perioder med årlig betalt ferie og perioder med sygeorlov medtages ikke
 * i eller er neutrale i forhold til beregningen af gennemsnittet" (direktiv
 * 2003/88/EF art. 16, litra b). Neutrale dage tages ud af både tæller og
 * nævner (`neutralAbsenceDates`, default = `absenceDates`). Se
 * docs/COMPLIANCE-TIDSREGISTRERINGSLOV.md.
 */

// ─── Types ───────────────────────────────────────────────────────────

export interface WeeklyAverageResult {
  averageHoursPerWeek: number;
  status: "ok" | "warning" | "violation";
  weeksInPeriod: number;
  totalHours: number;
}

export interface DailyRestViolation {
  date: string;
  previousEndTime: Date;
  nextStartTime: Date;
  restHours: number;
  /**
   * Hvilen begyndte for sent i døgnet: arbejdsdagen strakte sig over mere
   * end 13 t, så der ikke var plads til 11 t. `nextStartTime` er da døgnets
   * slutning, ikke næste arbejdsstart.
   */
  lateRest?: true;
}

export interface WeeklyRestViolation {
  weekStart: string;
  maxConsecutiveRestHours: number;
  /** Arbejde alle 7 dage i en uge, hvor ikke alle poster har klokkeslæt. */
  noDayOff?: true;
}

/** Dag hvor dagsummen overstiger 13 t (poster uden klokkeslæt — heuristik for 11 t hvile). */
export interface LongDayViolation {
  date: string;
  hours: number;
}

export interface ComplianceResult {
  exempt: boolean;
  weeklyAverage: WeeklyAverageResult;
  dailyRestViolations: DailyRestViolation[];
  weeklyRestViolations: WeeklyRestViolation[];
  /** Dagsum-heuristik: > 13 t på en dag uden en dokumenteret hvile-overtrædelse */
  longDays: LongDayViolation[];
  overallStatus: "ok" | "warning" | "violation";
}

/** Org-indstilling pr. regel: off (ignorér), warn (advar), block (afvis). */
export type ComplianceRuleMode = "off" | "warn" | "block";
export const COMPLIANCE_RULE_MODES = ["off", "warn", "block"] as const;

export type ComplianceRule = "48h" | "daily_rest" | "weekly_rest";

export interface ComplianceRuleSettings {
  rule48h: ComplianceRuleMode;
  dailyRest: ComplianceRuleMode;
  weeklyRest: ComplianceRuleMode;
}

export const DEFAULT_COMPLIANCE_RULE_SETTINGS: ComplianceRuleSettings = {
  rule48h: "warn",
  dailyRest: "warn",
  weeklyRest: "warn",
};

export const COMPLIANCE_RULE_LABELS: Record<ComplianceRule, string> = {
  "48h": "48 timers gennemsnit",
  daily_rest: "11 timers daglig hvile",
  weekly_rest: "24 timers ugentlig hvile",
};

/** Grænser (timer) — dagsum-heuristikken: 24 − 11 = 13 t. */
export const LIMIT_WEEKLY_AVERAGE = 48;
export const WARN_WEEKLY_AVERAGE = 45;
export const LIMIT_DAILY_REST = 11;
export const LIMIT_DAY_SUM = 13;
export const LIMIT_WEEKLY_REST = 24;

export interface ComplianceFinding {
  rule: ComplianceRule;
  severity: "warning" | "violation";
  /** Dato (eller ugens mandag for ugeregler), YYYY-MM-DD */
  date: string;
  /** Målt værdi (timer) */
  value: number;
  /** Grænsen der gælder (timer) */
  limit: number;
  /** Dansk besked til toast/banner/fejl */
  message: string;
}

export interface ComplianceEvaluation {
  /** false = mindst én regel i block-tilstand er overtrådt */
  allowed: boolean;
  /** Beskeder for blokerende overtrædelser */
  blocked: string[];
  /** Beskeder for advarsler (warn-tilstand eller "nærmer sig"-niveau) */
  warnings: string[];
  findings: ComplianceFinding[];
}

export interface TimeEntry {
  startTime?: Date | null;
  endTime?: Date | null;
  /** Duration in hours — used as fallback when start/end times are missing */
  hours?: number;
}

/** Post i vurderingsvinduet — `date` er dagen (lokal), timer som fallback uden klokkeslæt. */
export interface DatedTimeEntry extends TimeEntry {
  date: string;
}

export interface Employee {
  isSelfScheduler?: boolean;
}

/** Indstillinger til getComplianceStatus m.fl. */
export interface ComplianceContext {
  /** Godkendte hele fraværsdage (YYYY-MM-DD) — hvile i hvilereglerne */
  absenceDates?: Iterable<string>;
  /**
   * Fraværsdage der er neutrale i 48 t-gennemsnittet (§ 4: ferie, sygdom —
   * konservativt også barsel/orlov, omsorg m.m.; IKKE afspadsering).
   * Udeladt = alle `absenceDates`.
   */
  neutralAbsenceDates?: Iterable<string>;
  /** Dagsummer pr. dato (YYYY-MM-DD → timer) til > 13 t-heuristikken */
  dayTotals?: Readonly<Record<string, number>>;
}

// ─── Helpers ─────────────────────────────────────────────────────────

/**
 * Mandagen (YYYY-MM-DD) i ugen for et tidspunkt. Dag og uge er danske, uanset
 * serverens tidszone, som tidspostens egen dato (#1759).
 */
function weekKeyOf(instant: Date): string {
  return weekStartDateStr(toCopenhagenDateStr(instant));
}

function formatHours(value: number): string {
  return value.toLocaleString(toIntlLocale(currentSyncLocale()), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function formatDayDa(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${day}/${month}`;
}

function hoursBetween(a: Date, b: Date): number {
  return Math.abs(b.getTime() - a.getTime()) / (1000 * 60 * 60);
}

/**
 * Arbejdstimer for en post: `hours` (netto, fx efter pausefradrag) når sat,
 * ellers start→slut-spændet. Hvile måles altid på klokkeslættene.
 */
function entryHours(entry: TimeEntry): number {
  if (entry.hours != null) return entry.hours;
  if (entry.startTime && entry.endTime) {
    return hoursBetween(entry.startTime, entry.endTime);
  }
  return 0;
}

// ─── Core functions ──────────────────────────────────────────────────

/** Hverdage pr. uge som en neutral fraværsdag udgør en andel af (man–fre). */
const NEUTRAL_DAYS_PER_WEEK = 5;

/**
 * Calculate the rolling weekly average over a reference period.
 * Groups entries by ISO week and divides total hours by number of weeks.
 *
 * Neutralt fravær (arbejdstidslovens § 4, 2. pkt., #728) indgår hverken i
 * tælleren eller nævneren: hver neutral hverdag (man–fre) uden registreret
 * arbejde trækker 1/5 uge fra nævneren, så en hel ferieuge tæller 0 uger og
 * 2 sygedage 2/5 uge. Timer registreret på en fraværsdag tæller altid, og
 * dagen er så ikke neutral. Referenceperioden forlænges ikke — gennemsnittet
 * beregnes over den arbejdede del af perioden ("medtages ikke i").
 *
 * @param entries - Time entries with at least `startTime` or `hours`
 * @param context - `absenceDates` udvider spændet; neutrale dage trækkes
 *   fra nævneren
 */
export function calculate48hWeeklyAverage(
  entries: TimeEntry[],
  context: ComplianceContext = {},
): WeeklyAverageResult {
  const absenceDates = Array.from(context.absenceDates ?? []);
  if (entries.length === 0 && absenceDates.length === 0) {
    return {
      averageHoursPerWeek: 0,
      status: "ok",
      weeksInPeriod: 0,
      totalHours: 0,
    };
  }

  // Group by ISO week
  const weekMap = new Map<string, number>();
  const dates: string[] = [];
  // Dage med registreret arbejde pr. uge (til neutral-reglen)
  const workedDays = new Set<string>();
  const workedDaysByWeek = new Map<string, Set<string>>();

  for (const entry of entries) {
    const date = entry.startTime ?? entry.endTime;
    if (!date) continue;

    const day = toCopenhagenDateStr(date);
    dates.push(day);
    const weekKey = weekStartDateStr(day);
    const hours = entryHours(entry);
    weekMap.set(weekKey, (weekMap.get(weekKey) ?? 0) + hours);
    if (hours > 0) {
      workedDays.add(day);
      const set = workedDaysByWeek.get(weekKey) ?? new Set<string>();
      set.add(day);
      workedDaysByWeek.set(weekKey, set);
    }
  }
  // Fraværsdage: 0 timer; de afgrænser spændet, men neutrale dage trækkes
  // fra nævneren nedenfor
  for (const absence of absenceDates) {
    if (!isDateStr(absence)) continue;
    dates.push(absence);
    const weekKey = weekStartDateStr(absence);
    if (!weekMap.has(weekKey)) weekMap.set(weekKey, 0);
  }

  if (dates.length === 0) {
    return {
      averageHoursPerWeek: 0,
      status: "ok",
      weeksInPeriod: 0,
      totalHours: 0,
    };
  }

  let totalHours = 0;
  for (const hours of weekMap.values()) {
    totalHours += hours;
  }

  // Nævneren er antal ISO-uger fra første til sidste dag, begge inklusive
  // (mandag uge 1 → mandag uge 2 = 2 uger — ikke spændet i dage / 7).
  // Uger uden data tæller med, som direktivets referenceperiode.
  dates.sort();
  const firstWeek = weekStartDateStr(dates[0]);
  const latest = dates[dates.length - 1];
  const spanWeeks =
    (Date.parse(weekStartDateStr(latest)) - Date.parse(firstWeek)) /
      (7 * 24 * 60 * 60 * 1000) +
    1;

  // Neutrale hverdage uden registreret arbejde, pr. uge
  const neutralByWeek = new Map<string, number>();
  for (const absence of new Set(context.neutralAbsenceDates ?? absenceDates)) {
    if (!isDateStr(absence)) continue;
    if (isoWeekdayOfDateStr(absence) > 5) continue;
    if (workedDays.has(absence)) continue;
    if (absence < firstWeek || absence > latest) continue;
    const weekKey = weekStartDateStr(absence);
    neutralByWeek.set(weekKey, (neutralByWeek.get(weekKey) ?? 0) + 1);
  }
  let neutralWeeks = 0;
  for (const [weekKey, count] of neutralByWeek) {
    const share =
      Math.min(count, NEUTRAL_DAYS_PER_WEEK) / NEUTRAL_DAYS_PER_WEEK;
    // En uge tæller mindst med de dage, der faktisk er arbejdet (weekend-
    // arbejde i en ferieuge) — aldrig division med nul når der er timer
    const floor = (workedDaysByWeek.get(weekKey)?.size ?? 0) / 7;
    neutralWeeks += Math.min(share, 1 - floor);
  }
  const weeksInPeriod = Math.max(0, spanWeeks - neutralWeeks);

  if (weeksInPeriod <= 0) {
    return {
      averageHoursPerWeek: 0,
      status: "ok",
      weeksInPeriod: 0,
      totalHours: Math.round(totalHours * 100) / 100,
    };
  }

  const averageHoursPerWeek =
    Math.round((totalHours / weeksInPeriod) * 100) / 100;

  let status: "ok" | "warning" | "violation";
  if (averageHoursPerWeek > LIMIT_WEEKLY_AVERAGE) {
    status = "violation";
  } else if (averageHoursPerWeek >= WARN_WEEKLY_AVERAGE) {
    status = "warning";
  } else {
    status = "ok";
  }

  return {
    averageHoursPerWeek,
    status,
    weeksInPeriod: Math.round(weeksInPeriod * 100) / 100,
    totalHours: Math.round(totalHours * 100) / 100,
  };
}

/** Sorterede arbejdsperioder; overlappende og sammenstødende poster samles. */
function mergeSessions(
  entries: TimeEntry[],
): Array<{ startTime: Date; endTime: Date }> {
  const sorted = entries
    .filter(
      (e): e is TimeEntry & { startTime: Date; endTime: Date } =>
        e.startTime != null && e.endTime != null,
    )
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const merged: Array<{ startTime: Date; endTime: Date }> = [];
  for (const { startTime, endTime } of sorted) {
    const last = merged.at(-1);
    if (!last || startTime > last.endTime) merged.push({ startTime, endTime });
    else if (endTime > last.endTime) last.endTime = endTime;
  }
  return merged;
}

/**
 * Døgn uden 11 timers sammenhængende hvile (arbejdsmiljølovens § 50).
 *
 * Fortolkning: døgnet er de 24 timer fra arbejdets begyndelse efter den
 * seneste hvile på mindst 11 timer. I det døgn skal der være én ubrudt hvile
 * på 11 timer, så den skal begynde senest 13 timer efter arbejdsstart. Pauser
 * i løbet af dagen er derfor ikke brud i sig selv.
 *  - Nattevagt: døgnet følger vagten, ikke kalenderdagen, så 23-07 nat efter
 *    nat giver 16 t hvile.
 *  - Tilkald om natten bryder hvilen: den længste ubrudte del tæller, og
 *    samme nat giver højst ét fund.
 *  - Starter hvilen for sent (delt dag, fx 8-16 og 20-22), måles den til
 *    døgnets slutning.
 *
 *  - Arbejde uden pause hen over midnat måles også til døgnets slutning,
 *    fordi dagsummen deler timerne på to datoer.
 *
 * Kun poster med både start og slut indgår. Én lang, ubrudt arbejdsperiode
 * på samme dato fanges af dagsummen (`findLongDays`).
 */
export function findDailyRestViolations(
  entries: TimeEntry[],
): DailyRestViolation[] {
  const sessions = mergeSessions(entries);
  const violations: DailyRestViolation[] = [];
  const add = (v: DailyRestViolation) => {
    if (violations.some((other) => other.date === v.date)) return;
    violations.push({ ...v, restHours: Math.round(v.restHours * 100) / 100 });
  };

  let first = 0;
  while (first < sessions.length) {
    const dayStart = sessions[first].startTime;
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    // Længste pause, der begynder i døgnet, frem til første hvile på 11 t
    let longest = { rest: 0, next: -1 };
    let last = first;
    for (; last + 1 < sessions.length; last++) {
      const { endTime } = sessions[last];
      const rest = hoursBetween(endTime, sessions[last + 1].startTime);
      if (rest >= LIMIT_DAILY_REST || endTime >= dayEnd) break;
      if (rest > longest.rest) longest = { rest, next: last + 1 };
    }

    const { endTime } = sessions[last];
    const restInDay = Math.max(
      0,
      (dayEnd.getTime() - endTime.getTime()) / (60 * 60 * 1000),
    );
    const sameDate =
      toCopenhagenDateStr(sessions[last].startTime) ===
      toCopenhagenDateStr(endTime);
    if (restInDay >= LIMIT_DAILY_REST || (longest.next === -1 && sameDate)) {
      first = last + 1;
    } else if (longest.next !== -1 && longest.rest >= restInDay) {
      const next = sessions[longest.next];
      add({
        date: toCopenhagenDateStr(next.startTime),
        previousEndTime: sessions[longest.next - 1].endTime,
        nextStartTime: next.startTime,
        restHours: longest.rest,
      });
      first = longest.next;
    } else {
      add({
        date: toCopenhagenDateStr(sessions[last].startTime),
        previousEndTime: endTime,
        nextStartTime: dayEnd,
        restHours: restInDay,
        lateRest: true,
      });
      first = last + 1;
    }
  }

  return violations;
}

/**
 * Check that each 7-day period contains at least one 24-hour continuous
 * rest period (Danish/EU requirement).
 *
 * Groups entries by ISO week and for each week calculates the maximum gap
 * between consecutive work sessions (including gap before first session
 * from week start and after last session to week end).
 *
 * Uger med en hel fraværsdag (`context.absenceDates`) har pr. definition
 * mindst 24 t hvile og springes over. Har ikke alle ugens poster klokkeslæt
 * (timeseddel-celler), er arbejde på alle 7 dage også et brud.
 */
export function findWeeklyRestViolations(
  entries: Array<TimeEntry & { date?: string }>,
  context: ComplianceContext = {},
): WeeklyRestViolation[] {
  // Filter to entries with both start and end
  const valid = entries.filter(
    (e): e is TimeEntry & { startTime: Date; endTime: Date } =>
      e.startTime != null && e.endTime != null,
  );

  const absenceWeeks = new Set<string>();
  for (const absence of context.absenceDates ?? []) {
    if (isDateStr(absence)) absenceWeeks.add(weekStartDateStr(absence));
  }

  // Group by ISO week
  const weekEntries = new Map<
    string,
    Array<{ startTime: Date; endTime: Date }>
  >();

  for (const entry of valid) {
    const weekKey = weekKeyOf(entry.startTime);
    const bucket = weekEntries.get(weekKey);
    if (bucket) bucket.push(entry);
    else weekEntries.set(weekKey, [entry]);
  }

  const violations: WeeklyRestViolation[] = [];

  for (const [weekKey, weekEnts] of weekEntries) {
    if (absenceWeeks.has(weekKey)) continue;
    // Sort by start time
    weekEnts.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

    const weekStart = copenhagenDayStart(weekKey);
    const weekEnd = copenhagenDayStart(addDaysToDateStr(weekKey, 7));

    // Calculate gaps
    let maxGapHours = 0;

    // Gap from week start to first entry
    const gapBefore = hoursBetween(weekStart, weekEnts[0].startTime);
    maxGapHours = Math.max(maxGapHours, gapBefore);

    // Gaps between consecutive entries
    for (let i = 0; i < weekEnts.length - 1; i++) {
      const gap = hoursBetween(weekEnts[i].endTime, weekEnts[i + 1].startTime);
      maxGapHours = Math.max(maxGapHours, gap);
    }

    // Gap from last entry to week end
    const gapAfter = hoursBetween(
      weekEnts[weekEnts.length - 1].endTime,
      weekEnd,
    );
    maxGapHours = Math.max(maxGapHours, gapAfter);

    if (maxGapHours < LIMIT_WEEKLY_REST) {
      violations.push({
        weekStart: weekKey,
        maxConsecutiveRestHours: Math.round(maxGapHours * 100) / 100,
      });
    }
  }

  // Uger med poster uden klokkeslæt: arbejde på alle 7 dage
  const untimedWeeks = new Set<string>();
  const daysByWeek = new Map<string, Set<string>>();
  for (const entry of entries) {
    const day =
      entry.date || (entry.startTime && toCopenhagenDateStr(entry.startTime));
    if (!day || entryHours(entry) <= 0.005) continue;
    const weekStart = weekStartDateStr(day);
    if (!entry.startTime || !entry.endTime) untimedWeeks.add(weekStart);
    const days = daysByWeek.get(weekStart) ?? new Set<string>();
    days.add(day);
    daysByWeek.set(weekStart, days);
  }
  for (const weekStart of untimedWeeks) {
    if ((daysByWeek.get(weekStart)?.size ?? 0) < 7) continue;
    if (absenceWeeks.has(weekStart)) continue;
    if (violations.some((v) => v.weekStart === weekStart)) continue;
    violations.push({ weekStart, maxConsecutiveRestHours: 0, noDayOff: true });
  }

  return violations.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

/**
 * Dagsummer pr. lokal dato. Poster med klokkeslæt bidrager med start→slut-
 * varigheden, øvrige med `hours`.
 */
export function sumHoursByDay(
  entries: DatedTimeEntry[],
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const e of entries) {
    const h = entryHours(e);
    if (h <= 0) continue;
    totals[e.date] = Math.round(((totals[e.date] ?? 0) + h) * 100) / 100;
  }
  return totals;
}

/**
 * Dagsum-heuristik for 11 t hvile: > 13 t registreret på én kalenderdag
 * levner under 11 t hvile i det døgn. Bruges for poster uden klokkeslæt
 * (timeseddel-celler). Dage med en dokumenteret hvile-overtrædelse
 * (`skipDates`) udelades, så samme dag ikke tælles to gange.
 */
export function findLongDays(
  dayTotals: Readonly<Record<string, number>>,
  skipDates: Iterable<string> = [],
): LongDayViolation[] {
  const skip = new Set(skipDates);
  return Object.entries(dayTotals)
    .filter(([date, hours]) => !skip.has(date) && hours > LIMIT_DAY_SUM + 0.005)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, hours]) => ({ date, hours: Math.round(hours * 100) / 100 }));
}

/**
 * Combined compliance check for an employee.
 *
 * If the employee is a self-scheduler (arbejdstidslovens § 1, stk. 6), returns exempt=true
 * with no violations. Otherwise runs all checks and returns the worst status.
 */
export function getComplianceStatus(
  employee: Employee,
  entries: TimeEntry[],
  context: ComplianceContext = {},
): ComplianceResult {
  if (employee.isSelfScheduler) {
    return {
      exempt: true,
      weeklyAverage: {
        averageHoursPerWeek: 0,
        status: "ok",
        weeksInPeriod: 0,
        totalHours: 0,
      },
      dailyRestViolations: [],
      weeklyRestViolations: [],
      longDays: [],
      overallStatus: "ok",
    };
  }

  const weeklyAverage = calculate48hWeeklyAverage(entries, context);
  const dailyRestViolations = findDailyRestViolations(entries);
  const weeklyRestViolations = findWeeklyRestViolations(entries, context);
  const longDays = findLongDays(
    context.dayTotals ?? {},
    dailyRestViolations.map((v) => v.date),
  );

  // Determine overall status: worst of all checks
  let overallStatus: "ok" | "warning" | "violation" = weeklyAverage.status;

  if (
    dailyRestViolations.length > 0 ||
    weeklyRestViolations.length > 0 ||
    longDays.length > 0
  ) {
    overallStatus = "violation";
  }

  return {
    exempt: false,
    weeklyAverage,
    dailyRestViolations,
    weeklyRestViolations,
    longDays,
    overallStatus,
  };
}

// ─── Runtime-evaluering ved registrering (E11, #469) ─────────────────

export interface EvaluateEntryInput {
  settings: ComplianceRuleSettings;
  isSelfScheduler?: boolean;
  /**
   * Den nye/ændrede registrering. Udeladt = vurdér ugen `weekStart` som den
   * står (bruges ved indsend af timeseddel).
   */
  candidate?: {
    date: string;
    hours: number;
    startTime?: Date | null;
    endTime?: Date | null;
  };
  /** Mandag i ugen der vurderes (default: kandidatens uge) */
  weekStart?: string;
  /** Eksisterende poster i referenceperioden — UDEN dem kandidaten erstatter */
  entries: DatedTimeEntry[];
  /** Godkendte fraværsdage i referenceperioden */
  absenceDates?: Iterable<string>;
  /** Neutrale fraværsdage til 48 t-gennemsnittet (default: `absenceDates`) */
  neutralAbsenceDates?: Iterable<string>;
}

/**
 * Poster uden klokkeslæt (timeseddel-celler) skal ligge i en uge for 48 t-
 * gennemsnittet: de begynder ved dansk midnat på deres dato. Uden slut-tid
 * deltager de ikke i hvile-målingen.
 */
export function placeUntimedEntries(
  entries: DatedTimeEntry[],
): DatedTimeEntry[] {
  return entries.map((e) =>
    e.startTime
      ? e
      : { ...e, startTime: copenhagenDayStart(e.date), endTime: null },
  );
}

function pushFinding(
  out: ComplianceEvaluation,
  mode: ComplianceRuleMode,
  finding: ComplianceFinding,
): void {
  if (mode === "off") return;
  out.findings.push(finding);
  if (mode === "block" && finding.severity === "violation") {
    out.allowed = false;
    out.blocked.push(finding.message);
  } else {
    out.warnings.push(finding.message);
  }
}

/**
 * Vurdér ALLE tre regler for en ny/ændret registrering (eller en hel uge)
 * mod org'ens off/warn/block-indstilling. Ren funktion — DB-laget i
 * compliance-guard.ts samler input.
 *
 *  - 48 t: gennemsnit over referenceperioden inkl. kandidaten (> 48 =
 *    overtrædelse, ≥ 45 = advarsel); derudover advares altid når ugen alene
 *    passerer 48 t, så medarbejderen får signalet før gennemsnittet vipper.
 *  - 11 t hvile: med klokkeslæt måles den længste ubrudte hvile i døgnet
 *    (`findDailyRestViolations`); uden klokkeslæt bruges dagsummen (> 13 t).
 *  - 24 t ugehvile: med klokkeslæt måles længste sammenhængende pause i
 *    ugen; uden klokkeslæt: registreringer på alle 7 dage uden fraværsdag.
 */
export function evaluateEntryCompliance(
  input: EvaluateEntryInput,
): ComplianceEvaluation {
  const out: ComplianceEvaluation = {
    allowed: true,
    blocked: [],
    warnings: [],
    findings: [],
  };
  const { settings, candidate } = input;
  if (input.isSelfScheduler) return out;
  if (
    settings.rule48h === "off" &&
    settings.dailyRest === "off" &&
    settings.weeklyRest === "off"
  ) {
    return out;
  }

  const weekStart =
    input.weekStart ?? (candidate ? weekStartDateStr(candidate.date) : null);
  if (!weekStart) return out;
  const weekDays = new Set(
    Array.from({ length: 7 }, (_, i) => addDaysToDateStr(weekStart, i)),
  );
  const absenceDates = new Set(input.absenceDates ?? []);

  const all: DatedTimeEntry[] = candidate
    ? [
        ...input.entries,
        {
          date: candidate.date,
          hours: candidate.hours,
          startTime: candidate.startTime ?? null,
          endTime: candidate.endTime ?? null,
        },
      ]
    : [...input.entries];

  const forAverage = placeUntimedEntries(all);
  const dayTotals = sumHoursByDay(all);

  // ── 48 t ──
  if (settings.rule48h !== "off") {
    const avg = calculate48hWeeklyAverage(forAverage, {
      absenceDates,
      neutralAbsenceDates: input.neutralAbsenceDates,
    });
    const weekTotal = Array.from(weekDays).reduce(
      (sum, d) => sum + (dayTotals[d] ?? 0),
      0,
    );
    if (avg.status === "violation") {
      pushFinding(out, settings.rule48h, {
        rule: "48h",
        severity: "violation",
        date: weekStart,
        value: avg.averageHoursPerWeek,
        limit: LIMIT_WEEKLY_AVERAGE,
        message: syncT("enterprise.rule.avgViolation", {
          avg: formatHours(avg.averageHoursPerWeek),
          limit: LIMIT_WEEKLY_AVERAGE,
        }),
      });
    } else if (avg.status === "warning") {
      pushFinding(out, settings.rule48h, {
        rule: "48h",
        severity: "warning",
        date: weekStart,
        value: avg.averageHoursPerWeek,
        limit: LIMIT_WEEKLY_AVERAGE,
        message: syncT("enterprise.rule.avgWarning", {
          avg: formatHours(avg.averageHoursPerWeek),
          limit: LIMIT_WEEKLY_AVERAGE,
        }),
      });
    } else if (weekTotal > LIMIT_WEEKLY_AVERAGE + 0.005) {
      pushFinding(out, settings.rule48h, {
        rule: "48h",
        severity: "warning",
        date: weekStart,
        value: Math.round(weekTotal * 100) / 100,
        limit: LIMIT_WEEKLY_AVERAGE,
        message: syncT("enterprise.rule.weekInfo", {
          week: formatHours(weekTotal),
          limit: LIMIT_WEEKLY_AVERAGE,
        }),
      });
    }
  }

  // ── 11 t daglig hvile ──
  if (settings.dailyRest !== "off") {
    const relevantDates = candidate
      ? new Set([candidate.date, addDaysToDateStr(candidate.date, 1)])
      : weekDays;
    // Arbejde hen over midnat har fundet på datoen, hvor det begyndte. Gemmes
    // den sidste del for sig, hører fundet også til den.
    const endsCandidate = (v: DailyRestViolation) =>
      v.lateRest &&
      candidate?.startTime != null &&
      candidate.startTime < v.previousEndTime &&
      toCopenhagenDateStr(v.previousEndTime) === candidate.date;
    const timedViolations = findDailyRestViolations(all).filter(
      (v) => relevantDates.has(v.date) || endsCandidate(v),
    );
    for (const v of timedViolations) {
      pushFinding(out, settings.dailyRest, {
        rule: "daily_rest",
        severity: "violation",
        date: v.date,
        value: v.restHours,
        limit: LIMIT_DAILY_REST,
        message: syncT(
          v.lateRest
            ? "enterprise.rule.restInDay"
            : "enterprise.rule.restBefore",
          {
            rest: formatHours(v.restHours),
            day: formatDayDa(v.date),
            limit: LIMIT_DAILY_REST,
          },
        ),
      });
    }
    const checkDates = candidate ? [candidate.date] : Array.from(weekDays);
    const skip = new Set(timedViolations.map((v) => v.date));
    for (const date of checkDates) {
      if (skip.has(date)) continue;
      const total = dayTotals[date] ?? 0;
      if (total > LIMIT_DAY_SUM + 0.005) {
        pushFinding(out, settings.dailyRest, {
          rule: "daily_rest",
          severity: "violation",
          date,
          value: Math.round(total * 100) / 100,
          limit: LIMIT_DAY_SUM,
          message: syncT("enterprise.rule.daySum", {
            total: formatHours(total),
            day: formatDayDa(date),
            limit: LIMIT_DAILY_REST,
            max: LIMIT_DAY_SUM,
          }),
        });
      }
    }
  }

  // ── 24 t ugentlig hvile ──
  if (settings.weeklyRest !== "off") {
    const violation = findWeeklyRestViolations(
      all.filter((e) => weekDays.has(e.date)),
      { absenceDates },
    ).find((v) => v.weekStart === weekStart);
    if (violation) {
      pushFinding(out, settings.weeklyRest, {
        rule: "weekly_rest",
        severity: "violation",
        date: weekStart,
        value: violation.maxConsecutiveRestHours,
        limit: LIMIT_WEEKLY_REST,
        message: violation.noDayOff
          ? syncT("enterprise.rule.noFreeDay", { day: formatDayDa(weekStart) })
          : syncT("enterprise.rule.weeklyRest", {
              day: formatDayDa(weekStart),
              rest: formatHours(violation.maxConsecutiveRestHours),
              limit: LIMIT_WEEKLY_REST,
            }),
      });
    }
  }

  return out;
}
