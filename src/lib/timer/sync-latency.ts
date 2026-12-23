/**
 * Synk-latens (docs/sync.md, afsnit "Måling").
 *
 * Spørgsmålet: hvor lang tid går der, fra en timer startes på én enhed, til
 * en anden enhed ser den? Når en klient læser timerens tilstand og får en
 * session, som en ANDEN kilde startede for mindre end 5 min siden, tælles
 * første læsning pr. session og kilde: `nu − timer_sessions.created_at`.
 * Begge tidsstempler er serverens, så enhedernes ure spiller ingen rolle.
 *
 * To skridt, hver i sin egen transaktion (autocommit), så de to tabeller
 * hverken har en direkte nøgle eller et fælles `xmin`. Det er ikke en garanti
 * mod sammenkædning: nabo-`xmin` eller få observationer kan stadig afsløre en
 * måling (docs/sync.md):
 * 1. Deduplikering i `timer_sync_seen`: kun en uigennemsigtig nøgle (HMAC af
 *    session og læsende kilde med serverens hemmelighed, så den ikke kan
 *    sammenkædes med timer_sessions i databasen) og et udløb (sessionens
 *    målevindue rundet op til hele 5 min, ikke læsetidspunktet).
 *    timer-cleanup sletter rækken ved udløbet. Sessionsrækken røres ikke.
 * 2. Optælling i `timer_sync_latency`: kun døgn, kildenavne og en
 *    latens-spand. Ingen session, bruger, kunde eller klokkeslæt.
 *
 * Grænsen på 5 min holder en telefon, der først åbnes timer senere, ude af
 * tallet: det er synk, vi måler, ikke hvornår brugeren kigger.
 *
 * Kildenavnet er enhedstypen. To web-faner på hver sin computer er samme
 * kilde og måles derfor ikke mod hinanden.
 */
import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { getSigningSecret } from "@/lib/security/signing-secret";
import { timerEventOrigin } from "./events";

type Db = Pick<typeof dbType, "execute">;

export const SYNC_OBSERVATION_WINDOW_MINUTES = 5;
export const SYNC_OBSERVATION_RETENTION_DAYS = 30;

/**
 * Latens-spande (øvre grænse i ms). Den sidste er vinduet: længere latens
 * måles ikke. Median og 90-percentil vises som "højst" spandens grænse.
 */
export const SYNC_LATENCY_BUCKETS_MS = [
  500,
  1_000,
  2_000,
  3_000,
  5_000,
  10_000,
  15_000,
  30_000,
  60_000,
  120_000,
  SYNC_OBSERVATION_WINDOW_MINUTES * 60_000,
] as const;

/** Udløbet for deduplikeringen rundes op til hele så mange sekunder */
const SEEN_EXPIRY_ROUND_SECONDS = 5 * 60;

/**
 * Deduplikeringsnøglen: HMAC med serverens hemmelighed, så hverken
 * session-id eller kilde kan genfindes eller sammenkædes i databasen.
 */
export function syncSeenKey(sessionId: string, seenSource: string): string {
  return createHmac("sha256", getSigningSecret())
    .update(`timer-sync-seen\0${sessionId}\0${seenSource}`)
    .digest("hex");
}

export function latencyBucketMs(latencyMs: number): number {
  for (const b of SYNC_LATENCY_BUCKETS_MS) if (latencyMs <= b) return b;
  return SYNC_LATENCY_BUCKETS_MS[SYNC_LATENCY_BUCKETS_MS.length - 1];
}

/**
 * Tæl første læsning af en ny session fra en anden kilde. `db` må ikke være
 * en transaktion: de to skridt skal committes hver for sig. Fejl må aldrig
 * vælte læsningen: kald den med `void … .catch(() => {})`.
 */
export async function recordSyncObservation(
  db: Db,
  sessionId: string | null | undefined,
  seenSource: string,
  now: Date = new Date(),
): Promise<void> {
  if (!sessionId) return;
  const nowSql = sql`${now.toISOString()}::timestamptz`;
  const key = syncSeenKey(sessionId, seenSource);
  // Skridt 1: nøglen (session, kilde) gør to samtidige læsninger fra samme
  // kilde til én måling. Er sessionen ældre end vinduet, eller er det samme
  // kilde, vælger CTE'en intet. Udløbet er vinduets slutning rundet op, så
  // rækken lever, så længe sessionen kan tælle, og intet klokkeslæt fra
  // læsningen eller sessionen gemmes præcist.
  const seen = (await db.execute(sql`
    WITH candidate AS (
      SELECT s.source, s.created_at FROM timer_sessions s
      WHERE s.id = ${sessionId}::uuid
        AND s.source IS NOT NULL
        AND s.source <> ${seenSource}
        AND s.created_at > ${nowSql} - make_interval(mins => ${SYNC_OBSERVATION_WINDOW_MINUTES}::int)
    ), inserted AS (
      INSERT INTO timer_sync_seen (key, expires_at)
      SELECT ${key}, to_timestamp(ceil(extract(epoch FROM
          c.created_at + make_interval(mins => ${SYNC_OBSERVATION_WINDOW_MINUTES}::int))
          / ${SEEN_EXPIRY_ROUND_SECONDS}) * ${SEEN_EXPIRY_ROUND_SECONDS})
      FROM candidate c
      ON CONFLICT DO NOTHING
      RETURNING key
    )
    SELECT c.source AS start_source,
      GREATEST(0, (extract(epoch FROM (${nowSql} - c.created_at)) * 1000)::int) AS latency_ms
    FROM candidate c, inserted i`)) as unknown as Array<{
    start_source: string;
    latency_ms: number;
  }>;
  const [hit] = Array.from(seen);
  if (!hit) return;
  // Skridt 2 (egen transaktion): kun tælleren
  const day = now.toISOString().slice(0, 10);
  await db.execute(sql`
    INSERT INTO timer_sync_latency (day, start_source, seen_source, bucket_ms, count)
    VALUES (${day}::date, ${String(hit.start_source)}, ${seenSource}, ${latencyBucketMs(Number(hit.latency_ms))}, 1)
    ON CONFLICT (day, start_source, seen_source, bucket_ms)
    DO UPDATE SET count = timer_sync_latency.count + 1`);
}

/**
 * Kaldes fra hver læsning af timerens tilstand (timerSync og extension):
 * måler kun en kørende session, kilden udledes af kaldets headere, og en
 * fejl vælter aldrig læsningen.
 */
export function observeTimerRead(
  db: Db,
  headers: Pick<Headers, "get"> | null | undefined,
  declaredSource: "web" | "extension",
  row:
    | { isRunning: boolean | null; currentSessionId: string | null }
    | null
    | undefined,
): void {
  if (!row?.isRunning) return;
  void recordSyncObservation(
    db,
    row.currentSessionId,
    timerEventOrigin(headers, declaredSource).source,
  ).catch(() => {});
}

/**
 * Oprydning (timer-cleanup hvert 5. min): deduplikeringen slettes ved sit
 * udløb (sessionens målevindue rundet op til hele 5 min; derefter kan
 * sessionen ikke længere tælle), og tællerne efter 30 dage.
 */
export async function pruneSyncObservations(
  db: Db,
  now: Date = new Date(),
): Promise<void> {
  await db.execute(
    sql`DELETE FROM timer_sync_seen WHERE expires_at <= ${now.toISOString()}::timestamptz`,
  );
  const dayCutoff = new Date(
    now.getTime() - SYNC_OBSERVATION_RETENTION_DAYS * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  await db.execute(
    sql`DELETE FROM timer_sync_latency WHERE day < ${dayCutoff}::date`,
  );
}

export interface SyncLatencyRow {
  startSource: string;
  seenSource: string;
  count: number;
  /** Højst så mange ms (spandens øvre grænse) */
  p50Ms: number;
  p90Ms: number;
}

export interface SyncLatencySummary {
  days: number;
  count: number;
  p50Ms: number | null;
  p90Ms: number | null;
  byPath: SyncLatencyRow[];
}

/** Spanden hvor den kumulerede andel når `q` (spandene sorteret stigende) */
export function bucketQuantile(
  buckets: Array<{ bucketMs: number; count: number }>,
  q: number,
): number | null {
  const sorted = [...buckets].sort((a, b) => a.bucketMs - b.bucketMs);
  const total = sorted.reduce((s, b) => s + b.count, 0);
  if (total === 0) return null;
  let cum = 0;
  for (const b of sorted) {
    cum += b.count;
    if (cum >= q * total) return b.bucketMs;
  }
  return sorted[sorted.length - 1].bucketMs;
}

/** Median og 90-percentil de seneste `days` dage, samlet og pr. retning. */
export async function summarizeSyncLatency(
  db: Db,
  days = 7,
  now: Date = new Date(),
): Promise<SyncLatencySummary> {
  const since = new Date(now.getTime() - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const rows = (await db.execute(sql`
    SELECT start_source, seen_source, bucket_ms, sum(count)::int AS count
    FROM timer_sync_latency WHERE day >= ${since}::date
    GROUP BY 1, 2, 3`)) as unknown as Record<string, unknown>[];
  const all: Array<{ bucketMs: number; count: number }> = [];
  const paths = new Map<
    string,
    {
      startSource: string;
      seenSource: string;
      buckets: Array<{ bucketMs: number; count: number }>;
    }
  >();
  for (const r of Array.from(rows)) {
    const b = { bucketMs: Number(r.bucket_ms), count: Number(r.count) };
    all.push(b);
    const key = `${r.start_source}|${r.seen_source}`;
    const path = paths.get(key) ?? {
      startSource: String(r.start_source),
      seenSource: String(r.seen_source),
      buckets: [],
    };
    path.buckets.push(b);
    paths.set(key, path);
  }
  const count = all.reduce((s, b) => s + b.count, 0);
  const byPath = [...paths.values()]
    .map((p) => ({
      startSource: p.startSource,
      seenSource: p.seenSource,
      count: p.buckets.reduce((s, b) => s + b.count, 0),
      p50Ms: bucketQuantile(p.buckets, 0.5) ?? 0,
      p90Ms: bucketQuantile(p.buckets, 0.9) ?? 0,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);
  return {
    days,
    count,
    p50Ms: bucketQuantile(all, 0.5),
    p90Ms: bucketQuantile(all, 0.9),
    byPath,
  };
}
