import { eq, sql } from "drizzle-orm";
import type { db as DbClient } from "@/lib/db";
import { timeEntrySegments } from "@/lib/db/schema";
import { TIMER_ENTRY_SOURCES } from "@/lib/stability/detectors";

type Db = Pick<typeof DbClient, "execute">;

/**
 * SQL: posten (alias `t`) stammer fra en timer: source i
 * TIMER_ENTRY_SOURCES, eller en timer-hændelse har samme sessionsstart
 * (±3 s). Web-timerens stop gemmer med source "manual", så source alene er
 * ikke nok. Opslaget bruger timer_events_user_created_idx. Samme regel som
 * stabilitetsvagtens `hours_mismatch`, så skrivestierne og vagten er enige
 * om, hvilke poster der skal kunne rummes i deres tidsrum.
 */
export function timerOriginSql(t: string) {
  const alias = sql.raw(t);
  const sources = sql.join(
    TIMER_ENTRY_SOURCES.map((s) => sql`${s}`),
    sql`, `,
  );
  return sql`(${alias}.source IN (${sources}) OR EXISTS (
    SELECT 1 FROM timer_events ev
    WHERE ev.user_id = ${alias}.user_id
      AND ev.created_at >= ${alias}.start_time - interval '1 day'
      AND ev.created_at <= ${alias}.created_at + interval '5 minutes'
      AND ev.start_time BETWEEN ${alias}.start_time - interval '3 seconds'
                            AND ${alias}.start_time + interval '3 seconds'
  ))`;
}

/**
 * Stammer tidsposten fra en timer? Manuelle, importerede og API-oprettede
 * poster må gerne have timer ≠ slut − start (brugeren skriver begge felter)
 * og skal ikke flyttes eller afvises.
 *
 * `source` og `startTime` er rækken, som den gemmes (en opdatering kan ændre
 * begge); de afgør svaret frem for den gemte række, så skrivestien vurderer
 * det samme, som vagten senere ser. Udeladt (`undefined`) = den gemte værdi.
 */
export async function isTimerOriginEntry(
  db: Db,
  entry: { id: string; source?: string | null; startTime?: Date | null },
): Promise<boolean> {
  if (
    entry.source &&
    (TIMER_ENTRY_SOURCES as readonly string[]).includes(entry.source)
  ) {
    return true;
  }
  const source =
    entry.source === undefined ? sql`e.source` : sql`${entry.source}::text`;
  const start =
    entry.startTime === undefined
      ? sql`e.start_time`
      : entry.startTime
        ? sql`${entry.startTime.toISOString()}::timestamp`
        : sql`NULL::timestamp`;
  const result = (await db.execute(
    sql`SELECT ${timerOriginSql("t")} AS origin FROM (
      SELECT e.id, e.user_id, e.created_at, ${start} AS start_time, ${source} AS source
      FROM time_entries e WHERE e.id = ${entry.id}
    ) t`,
  )) as unknown as { origin: unknown }[];
  const origin = result[0]?.origin;
  return origin === true || origin === "t" || origin === "true";
}

/**
 * Skal postens timetal kunne rummes i slut − start? Kun timer-poster med et
 * tidsrum og uden segmenter (med segmenter er det segmenterne, der tæller).
 * Samme afgrænsning som `hours_mismatch` i stabilitetsvagten.
 */
export async function hoursMustFitSpan(
  db: Db & Pick<typeof DbClient, "query">,
  entry: {
    id: string;
    source?: string | null;
    startTime: Date | null;
    endTime: Date | null;
  },
): Promise<boolean> {
  if (!entry.startTime || !entry.endTime) return false;
  const segment = await db.query.timeEntrySegments.findFirst({
    where: eq(timeEntrySegments.timeEntryId, entry.id),
    columns: { id: true },
  });
  if (segment) return false;
  return isTimerOriginEntry(db, entry);
}
