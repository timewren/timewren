import { type SQL, sql } from "drizzle-orm";
import { EXPECTED_INTERVAL_MINUTES } from "@/lib/cron/expected-schedule";
import type { db as dbType } from "@/lib/db";
import { toUtcSql } from "@/lib/time/db-timestamp";
import type { TimerEventSource } from "./events";

/**
 * Livstegn fra klienter, der læser timeren uden at skrive den, til serverens
 * auto-pause (server-auto-pause.ts) og zombie-oprydningen (zombie.ts).
 *
 * Web-fanen skriver `timer_states.last_synced_at` hvert 30. sekund, mens
 * timeren kører. De andre klienter læser kun:
 * - extensionen: `extension.getTimerStateWithVersion` hvert minut,
 * - desktop: SSE-strømmen (/api/ext/stream) pinges hvert 25. sekund,
 * - mobilappen: `timerSync.getStateWithVersion` hvert 30. sekund, mens den
 *   er i forgrunden (i baggrunden: intet livstegn).
 * Netop de læsninger stempler `timer_states.client_seen_at` her. Andre kald
 * med samme token eller session (fakturalisten, rapporter, API-nøgler)
 * stempler ikke: de viser ikke den kørende timer.
 *
 * Kun en kørende række stemples, og højst én gang pr. CLIENT_SEEN_STAMP_MS
 * (prædikatet i WHERE), så pollingen ikke skriver hvert minut. Version og
 * last_synced_* røres ikke: et livstegn er ingen ændring af timeren.
 *
 * Læser mobilappen en kørende timer, overtager den visningen (notifikation
 * med stopknap) uden at skrive og bliver tavs, når telefonen låses. Læsningen
 * sætter derfor også `mobile_run_start`, så perioden får mobilfristen. Den
 * sættes uden om 5-minutters-loftet, men kun én gang pr. periode.
 */

export const CLIENT_SEEN_STAMP_MS = 5 * 60_000;

/**
 * Efter en serverstart (også den første med `client_seen_at`, hvor feltet er
 * NULL overalt) skal læserne nå at koble på igen og stemple, før cron'en
 * bedømmer livstegnene: extensionen læser hvert minut, desktop stempler ved
 * tilslutning og hvert 25. s, mobilappen hvert 30. s i forgrunden. Indtil da
 * springer timer-cleanup serverens auto-pause og zombie-oprydningen over.
 */
export const LIVENESS_WARMUP_MS = CLIENT_SEEN_STAMP_MS + 60_000;

export function livenessWarmedUp(
  uptimeMs: number = process.uptime() * 1000,
): boolean {
  return uptimeMs >= LIVENESS_WARMUP_MS;
}

/** Giv oprydningen en hel kørsel efter opvarmningen, selv ved samtidig cron. */
export function runawayWatchReady(uptimeMs = process.uptime() * 1000): boolean {
  return (
    uptimeMs >=
    LIVENESS_WARMUP_MS + EXPECTED_INTERVAL_MINUTES["timer-cleanup"] * 60_000
  );
}

/** Mindste tavshed før en kørsel, mobilappen har startet eller læst, pauses */
export const MOBILE_MIN_SILENCE_MINUTES = 16 * 60;
const STAMP_SLACK_SECONDS = Math.ceil(CLIENT_SEEN_STAMP_MS / 1000);

/** Seneste livstegn på rækken `t` (NULL-felter falder tilbage til start) */
export function lastSeenSql(t: SQL): SQL {
  return sql`GREATEST(${t}.start_time, ${t}.last_synced_at, ${t}.client_seen_at)`;
}

/** Seneste tidspunkt en klient kan have levet: et læsestempel + intervallet */
function aliveUntilSql(t: SQL): SQL {
  return sql`GREATEST(${t}.start_time, ${t}.last_synced_at,
    ${t}.client_seen_at + make_interval(secs => ${STAMP_SLACK_SECONDS}::int))`;
}

/** Mobilappen har startet, genoptaget, ændret eller læst netop den kørende periode */
function mobileRunSql(t: SQL): SQL {
  // Loggen dækker perioder startet før mobile_run_start blev indført.
  return sql`(${t}.mobile_run_start IS NOT DISTINCT FROM ${t}.start_time OR EXISTS (SELECT 1 FROM timer_events e
      WHERE e.user_id = ${t}.user_id
        AND e.created_at >= ${t}.start_time - interval '1 day'
        AND e.start_time = ${t}.start_time
        AND e.source = 'mobile'
        AND e.event IN ('start', 'resume', 'adopt', 'client_change', 'time_change')))`;
}

/**
 * Loft for en glemt timer (runaway_timer): en åben web-fane, extension eller
 * desktop læser timeren hele dagen, så livstegnene alene aldrig gør den
 * forladt. Krydser sessionen loftet i den igangværende periode, mens en klient
 * stadig læser, pauses den alligevel. Tiden tælles med til seneste livstegn,
 * som er højst ~10 min gammelt (et læsestempel skrives højst hvert
 * CLIENT_SEEN_STAMP_MS og regnes som levende ét interval mere). En halv time
 * under stabilitetsvagtens 10 t, så oprydningen (hvert 5. min) altid når
 * først. Genoptager brugeren efter loftspausen, er det et bevidst valg:
 * perioden pauses ikke igen.
 */
export const RUN_CEILING_MINUTES = 9 * 60 + 30;

/**
 * Årsagen i serverens pausehændelse (`detail.cause`): loftet nedenfor eller
 * almindelig tavshed. Kun en loftspause fritager en genoptagelse fra loftet.
 */
export const CEILING_PAUSE_CAUSE = "ceiling";
export const INACTIVE_PAUSE_CAUSE = "inactive";

/**
 * Loftsreglen alene: sessionen krydser loftet i den igangværende periode,
 * mens en klient stadig læser. `alias` er timer_states-rækkens navn.
 */
export function crossedCeilingSql(alias: "timer_states" | "t", now: Date): SQL {
  const t = sql.raw(alias);
  const nowSql = sql`${toUtcSql(now)}::timestamp`;
  const ceilingSeconds = sql.raw(String(RUN_CEILING_MINUTES * 60));
  const base = sql`COALESCE(${t}.base_seconds, 0)`;
  // Kun mens en klient stadig læser (ellers gælder reglen ovenfor, og en
  // tavs mobil venter sine 16 t): så lander pausen højst ~10 min før nu. Den
  // kan derfor lande lidt under loftet. En genoptagelse fra under loftet
  // fritages kun, når serveren pausede sessionen så tæt på loftet NETOP på
  // grund af loftet. En manuel pause ved 9 t 25 min, eller en pause efter
  // tavshed (fx sidste heartbeat ved 9 t 23 min), krydser loftet og pauses
  // som alle andre.
  const resumedPastCeiling = sql.raw(
    String(RUN_CEILING_MINUTES * 60 - (2 * CLIENT_SEEN_STAMP_MS) / 1000),
  );
  const ceilingPaused = sql`EXISTS (SELECT 1 FROM timer_events e
      WHERE e.user_id = ${t}.user_id
        AND e.event = 'pause'
        AND e.source = 'cron'
        AND e.detail->>'reason' = 'server_auto_pause'
        AND e.detail->>'cause' = ${CEILING_PAUSE_CAUSE}
        AND e.detail->>'sessionId' = ${t}.current_session_id::text
        AND e.base_seconds >= ${resumedPastCeiling})`;
  // "Læser stadig": en sync inden for ét stempelinterval, eller et
  // læsestempel inden for to (det skrives højst hvert interval)
  const readingNow = sql`(${nowSql} - make_interval(secs => ${STAMP_SLACK_SECONDS}::int))`;
  return sql`(${base} < ${ceilingSeconds}
    AND ${base} + extract(epoch FROM (${nowSql} - ${t}.start_time)) >= ${ceilingSeconds}
    AND ${aliveUntilSql(t)} >= ${readingNow}
    AND NOT (${base} >= ${resumedPastCeiling} AND ${ceilingPaused}))`;
}

/** Prædikatet for en forladt timer; `alias` er timer_states-rækkens navn. */
export function abandonedPredicate(
  alias: "timer_states" | "t",
  now: Date,
): SQL {
  const t = sql.raw(alias);
  const nowSql = sql`${toUtcSql(now)}::timestamp`;
  const cutoff = sql`(${nowSql} - make_interval(mins => ${t}.auto_pause_after_minutes))`;
  const mobileCutoff = sql`(${nowSql} - make_interval(mins => ${MOBILE_MIN_SILENCE_MINUTES}::int))`;
  return sql`${t}.is_running = true
    AND ${t}.start_time IS NOT NULL
    AND ${t}.intent IS NULL
    AND COALESCE(${t}.auto_pause_after_minutes, 0) > 0
    AND ((${aliveUntilSql(t)} < ${cutoff}
      AND (${aliveUntilSql(t)} < ${mobileCutoff} OR NOT ${mobileRunSql(t)}))
      OR ${crossedCeilingSql(alias, now)})`;
}

type Db = Pick<typeof dbType, "execute">;

export async function stampClientLiveness(
  db: Db,
  userId: string,
  now: Date = new Date(),
  source?: TimerEventSource,
): Promise<void> {
  const nowSql = sql`${toUtcSql(now)}::timestamp`;
  const staleBefore = sql`${toUtcSql(new Date(now.getTime() - CLIENT_SEEN_STAMP_MS))}::timestamp`;
  const isMobile = source === "mobile";
  const markRun = isMobile ? sql`, mobile_run_start = start_time` : sql``;
  const unmarkedRun = isMobile
    ? sql` OR mobile_run_start IS DISTINCT FROM start_time`
    : sql``;
  await db.execute(
    sql`UPDATE timer_states SET client_seen_at = ${nowSql}${markRun}
      WHERE user_id = ${userId}
        AND is_running = true
        AND (client_seen_at IS NULL OR client_seen_at < ${staleBefore}${unmarkedRun})`,
  );
}
