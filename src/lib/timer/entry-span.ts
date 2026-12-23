import { entryDateFromStr, toCopenhagenDateStr } from "@/lib/time/copenhagen";

/**
 * Starttiden på en tidspost fra en timer.
 *
 * En timer-post skal kunne rummes i sit eget tidsrum: timer ≤ slut − start.
 * Timeren tæller dog mere end vægur-tiden siden `startTime`, når brugeren
 * har lagt tid til ("startede tidligere", `base_seconds` uden at flytte
 * starten), og når den har været pauset og genoptaget (genoptagelsen sætter
 * `start_time` til genoptagelses-øjeblikket og bærer den tidligere tid i
 * `base_seconds`). Gemmes posten med den seneste segment-start, får den flere
 * timer end slut − start: stabilitetsvagten melder `hours_mismatch`, og
 * rapporter og tidslinjen viser posten på det forkerte tidspunkt
 * (prod 10.-19/11-2026).
 *
 * Reglen: kan timetallet ikke rummes i tidsrummet (mere end tolerancen),
 * flyttes starten til slut − timer. En pause (timer < tidsrum) er i orden og
 * røres ikke. Kun poster fra en timer normaliseres — manuelle, API- og
 * import-poster må gerne have timer ≠ tidsrum.
 */

/**
 * Hvor meget timetallet må overstige slut − start (timer). Samme tolerance
 * som stabilitetsvagtens `hours_mismatch`-detektor, så en normaliseret post
 * aldrig bliver meldt — og afrunding (timer gemmes i hundrededele) ikke
 * flytter starten på en ellers korrekt post.
 */
export const TIMER_SPAN_TOLERANCE_HOURS = 0.25;

const MS_PER_HOUR = 3_600_000;

/** `time_entries.hours` er numeric(5,2): starten regnes af det gemte tal. */
function storedHours(hours: number): number {
  return Math.round(hours * 100) / 100;
}

function validDate(d: Date | null | undefined): d is Date {
  return d instanceof Date && !Number.isNaN(d.getTime());
}

/**
 * Starttiden posten skal gemmes med: `startTime` uændret, eller slut − timer
 * når timetallet ikke kan rummes i tidsrummet. `null`/ugyldige tidspunkter
 * returneres uændret (posten har intet tidsrum at rette).
 */
export function timerEntryStart(input: {
  startTime: Date | null;
  endTime: Date | null;
  hours: number;
}): Date | null {
  const { startTime, endTime } = input;
  if (!validDate(startTime) || !validDate(endTime)) return startTime;
  const hours = storedHours(input.hours);
  if (!(hours > 0)) return startTime;
  const spanHours = (endTime.getTime() - startTime.getTime()) / MS_PER_HOUR;
  if (spanHours >= hours - TIMER_SPAN_TOLERANCE_HOURS) return startTime;
  return new Date(endTime.getTime() - Math.round(hours * MS_PER_HOUR));
}

/**
 * Har posten flere timer, end slut − start kan rumme (mere end tolerancen)?
 * Uden et gyldigt tidsrum: nej.
 */
export function hoursExceedSpan(input: {
  startTime: Date | null;
  endTime: Date | null;
  hours: number;
}): boolean {
  if (!validDate(input.startTime) || !validDate(input.endTime)) return false;
  return timerEntryStart(input) !== input.startTime;
}

/**
 * En delvis opdatering (desktop-synk) lagt oven på den gemte post: kan det
 * samlede timetal ikke rummes i det samlede tidsrum, er svaret den start,
 * posten skal have (slut − timer), som når en timer gemmes. `null` = intet
 * at flytte. `undefined` i patchen = feltet sendes ikke.
 */
export function startForPartialUpdate(
  existing: {
    startTime: Date | null;
    endTime: Date | null;
    hours: string | number | null;
  },
  patch: { startTime?: unknown; endTime?: unknown; hours?: unknown },
): Date | null {
  const pick = (value: unknown, fallback: Date | null) =>
    value === undefined ? fallback : value instanceof Date ? value : null;
  const merged = {
    startTime: pick(patch.startTime, existing.startTime),
    endTime: pick(patch.endTime, existing.endTime),
    hours: Number.parseFloat(String(patch.hours ?? existing.hours ?? "")),
  };
  if (!Number.isFinite(merged.hours) || !hoursExceedSpan(merged)) return null;
  return timerEntryStart(merged);
}

/**
 * Normalisér en timer-gemning (ISO-strenge som i tRPC-inputtet). Flyttes
 * starten, følger datoen med, når den stod på den gamle starts danske dato —
 * en dato brugeren selv har valgt (en anden dag) røres ikke.
 */
export function normalizeTimerEntryInput<
  T extends {
    startTime?: string | null;
    endTime?: string | null;
    hours: number;
    date: string;
  },
>(input: T): T {
  if (!input.startTime || !input.endTime) return input;
  const start = new Date(input.startTime);
  const end = new Date(input.endTime);
  const next = timerEntryStart({
    startTime: start,
    endTime: end,
    hours: input.hours,
  });
  // Samme objekt = uændret (også et ugyldigt tidspunkt, som røres ikke)
  if (!next || next === start) return input;
  const datePinnedToStart = input.date === toCopenhagenDateStr(start);
  return {
    ...input,
    startTime: next.toISOString(),
    date: datePinnedToStart ? toCopenhagenDateStr(next) : input.date,
  };
}

/**
 * Et rettet timetal på en post med tidsrum (time.quickUpdateHours rører kun
 * timerne). Kan det nye timetal ikke rummes i slut − start, flyttes starten
 * som ved en timer-gemning; ellers fik posten flere timer end sit eget
 * tidsrum, og stabilitetsvagten meldte `hours_mismatch` (Sentry
 * TIMETRACK-1W, -2G). Datoen følger kun med, når den stod på den gamle
 * starts danske dag. `null` = intet at flytte.
 */
export function spanForEditedHours(
  entry: { startTime: Date | null; endTime: Date | null; date: Date },
  hours: number,
): { startTime: Date; date: Date } | null {
  const { startTime } = entry;
  const next = timerEntryStart({
    startTime,
    endTime: entry.endTime,
    hours,
  });
  if (!startTime || !next || next === startTime) return null;
  // `date` er UTC-midnat på den danske dag (copenhagen.ts).
  const pinnedToStart =
    entry.date.toISOString().slice(0, 10) === toCopenhagenDateStr(startTime);
  return {
    startTime: next,
    date: pinnedToStart
      ? entryDateFromStr(toCopenhagenDateStr(next))
      : entry.date,
  };
}

/**
 * Klientens starttid for en stoppet timer: sessionens første start, men
 * aldrig senere end slut − sporet tid. Den tidlige grænse dækker tid lagt
 * til ("startede tidligere") og en sessionsstart, som en synk fra serveren
 * har sat til seneste genoptagelse.
 */
export function stoppedTimerStart(
  sessionStart: Date,
  end: Date,
  trackedSeconds: number,
): Date {
  const fromTracked = end.getTime() - Math.max(0, trackedSeconds) * 1000;
  return new Date(Math.min(sessionStart.getTime(), fromTracked));
}
