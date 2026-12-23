/**
 * Ur-forskel mellem enhed og server (docs/sync.md, afsnit "Ur-forskel").
 *
 * Klienterne sender timerens starttid fra deres eget ur. Går en telefon 10
 * min for stærkt, står starttiden 10 min ude i fremtiden på serveren, og alle
 * andre enheder viser for lidt tid (eller negativ tid), indtil timeren
 * stoppes. En starttid i fremtiden kan aldrig være rigtig, så serveren
 * retter den:
 *
 * - En skrivning, der starter en NY session (frisk eller køet start), får
 *   serverens nu som start.
 * - Alle andre skrivninger (heartbeat, pause, kundeskift) beholder rækkens
 *   start. Vagterne sammenligner stadig klientens rå start med rækkens, så
 *   en forældet klient afvises som før og adopterer serverens tilstand.
 *
 * Tolerancen (2 min) gør, at almindelig ur-forskel og netværksforsinkelse
 * aldrig rører noget. Klienter, der vil gøre det rigtigt, bruger
 * `serverTime` fra svarene til at regne deres forskel ud (`clockOffsetMs`).
 */
import { type SQL, sql } from "drizzle-orm";
import { timerStates } from "@/lib/db/schema";
import { toUtcSql } from "@/lib/time/db-timestamp";

export const FUTURE_START_TOLERANCE_MS = 120_000;

/** Ligger starttiden mere end tolerancen ude i fremtiden? */
export function isFutureStart(
  start: Date | number | null | undefined,
  now: Date,
): boolean {
  if (start === null || start === undefined) return false;
  const ms = typeof start === "number" ? start : start.getTime();
  return ms > now.getTime() + FUTURE_START_TOLERANCE_MS;
}

/** Starttiden for en ny session: aldrig senere end serverens nu (+ tolerance). */
export function clampNewSessionStart(
  start: Date | null,
  now: Date,
): Date | null {
  return isFutureStart(start, now) ? new Date(now.getTime()) : start;
}

/** Hvor mange ms klientens start lå ude i fremtiden (0 når den er i orden). */
export function futureStartSkewMs(
  start: Date | number | null | undefined,
  now: Date,
): number {
  if (!isFutureStart(start, now)) return 0;
  const ms = typeof start === "number" ? start : (start as Date).getTime();
  return ms - now.getTime();
}

/**
 * SET-værdi for en skrivning til en eksisterende session, hvis start ligger i
 * fremtiden: en kørende rækkes start bevares; en pauset eller ryddet række
 * (genoptag) får serverens nu.
 */
export function keepRowStartSql(now: Date): SQL {
  const nowSql = sql`${toUtcSql(now)}::timestamp`;
  return sql`CASE WHEN COALESCE(${timerStates.isRunning}, false) AND ${timerStates.startTime} IS NOT NULL THEN ${timerStates.startTime} ELSE ${nowSql} END`;
}

/**
 * Klientens ur-forskel ud fra serverens tid i et svar: positiv = klienten går
 * bagud. Klienter lægger den til deres eget ur, før de sender tidsstempler.
 * Rundturen halveres, så forsinkelsen ikke tælles med.
 */
export function clockOffsetMs(
  serverTimeIso: string,
  sentAtMs: number,
  receivedAtMs: number,
): number {
  const server = Date.parse(serverTimeIso);
  if (Number.isNaN(server)) return 0;
  const midpoint = sentAtMs + (receivedAtMs - sentAtMs) / 2;
  return Math.round(server - midpoint);
}
