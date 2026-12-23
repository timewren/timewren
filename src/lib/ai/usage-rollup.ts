/**
 * Anonymises the AI log. Rows older than 90 days are added to daily totals in
 * ai_usage_daily and deleted, so nothing links them to a person or an
 * organization: only day, operation, provider, model, status and sums are kept.
 */
import { sql } from "drizzle-orm";
import type { db as DbClient } from "@/lib/db";

export const AI_LOG_RETENTION_DAYS = 90;

/**
 * A row names a value only when this many customers share the row that day.
 * Smaller groups first lose provider and model. If they are still too small,
 * they go into one row where everything is "other", together with the smallest
 * named row if that is needed to reach the limit. The day's sums stay right.
 * Only a day with fewer customers in total has a row below the limit, and that
 * row says nothing but the day and its sums.
 */
const MIN_CUSTOMERS = 5;

const TIME_LIMIT_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Public model names. Customers type the model themselves, so anything else
 * (a fine-tuned or self-hosted model can carry a company name) is "other".
 */
const PUBLIC_MODELS: [provider: string, pattern: string][] = [
  ["none", "^rule-based$"],
  [
    "openai",
    "^(gpt-[0-9](\\.[0-9])?o?|o[0-9])(-(mini|nano|turbo|pro|preview|[0-9]{1,4}))*$",
  ],
  [
    "anthropic",
    "^claude(-(opus|sonnet|haiku|fable|latest|[0-9](\\.[0-9])?|20[0-9]{6}))+$",
  ],
  [
    "mistral",
    "^(mistral|ministral)(-(tiny|small|medium|large|latest|[0-9]{1,2}b|[0-9]{4}))+$",
  ],
  ["ordbogen", "^odin-[0-9](\\.[0-9])?$"],
];

const providerCase = sql`CASE ${sql.join(
  PUBLIC_MODELS.map(
    ([provider, pattern]) => sql`WHEN model ~ ${pattern} THEN ${provider}`,
  ),
  sql` `,
)} ELSE 'other' END`;

export interface AiUsageRollup {
  /** Log rows added to the totals and deleted */
  rows: number;
  days: number;
  /** The time ran out; the next run continues. */
  unfinished: boolean;
}

/**
 * Each day is one statement: the rows it deletes are exactly the rows it adds,
 * so a run that stops halfway or runs again never counts a row twice. Only whole
 * days are taken, so the number of customers is counted over the full day.
 */
export async function rollUpAiUsage(
  db: Pick<typeof DbClient, "execute">,
  {
    now = new Date(),
    timeLimitMs = TIME_LIMIT_MS,
  }: { now?: Date; timeLimitMs?: number } = {},
): Promise<AiUsageRollup> {
  const deadline = Date.now() + timeLimitMs;
  // created_at is `timestamp` without a zone, in UTC. The first day to keep is
  // the one after the day that turns 90 days old today: no row gets older.
  const firstKept = new Date(
    now.getTime() - (AI_LOG_RETENTION_DAYS - 1) * DAY_MS,
  )
    .toISOString()
    .slice(0, 10);
  const days = await db.execute<{ day: string }>(sql`
    SELECT DISTINCT created_at::date::text AS day FROM ai_processing_logs
    WHERE created_at < ${firstKept}::date ORDER BY 1`);

  const result: AiUsageRollup = { rows: 0, days: 0, unfinished: false };
  for (const { day } of days) {
    if (Date.now() >= deadline) {
      result.unfinished = true;
      break;
    }
    const [{ rows }] = await db.execute<{ rows: number }>(sql`
      WITH gone AS (
        DELETE FROM ai_processing_logs
        WHERE created_at >= ${day}::date AND created_at < ${day}::date + 1
        RETURNING coalesce(organization_id, user_id) AS customer,
          operation, model, status, token_count, processing_time_ms
      ), named AS (
        SELECT operation, status, customer, token_count, processing_time_ms,
          provider, CASE WHEN provider = 'other' THEN 'other' ELSE model END AS model
        FROM (SELECT *, ${providerCase} AS provider FROM gone) AS raw
      ), exact AS (
        SELECT operation, provider, model, status FROM named
        GROUP BY 1, 2, 3, 4
        HAVING count(DISTINCT customer) >= ${MIN_CUSTOMERS}
      ), folded AS (
        SELECT n.operation, n.status, n.customer, n.token_count,
          n.processing_time_ms,
          CASE WHEN e.model IS NULL THEN 'other' ELSE n.provider END AS provider,
          CASE WHEN e.model IS NULL THEN 'other' ELSE n.model END AS model
        FROM named n LEFT JOIN exact e
          USING (operation, provider, model, status)
      ), shared AS (
        SELECT operation, provider, model, status,
          row_number() OVER (ORDER BY count(DISTINCT customer),
            operation, provider, model, status) AS size_rank
        FROM folded GROUP BY 1, 2, 3, 4
        HAVING count(DISTINCT customer) >= ${MIN_CUSTOMERS}
      ), rest AS (
        SELECT count(*) > 0 AND count(DISTINCT customer) < ${MIN_CUSTOMERS}
          AS too_small
        FROM folded f WHERE NOT EXISTS (
          SELECT 1 FROM shared s
          WHERE (s.operation, s.provider, s.model, s.status)
            = (f.operation, f.provider, f.model, f.status))
      ), kept AS (
        SELECT * FROM shared, rest WHERE NOT (too_small AND size_rank = 1)
      ), added AS (
        INSERT INTO ai_usage_daily AS total
          (day, operation, provider, model, status, calls, tokens, processing_ms)
        SELECT ${day}::date,
          coalesce(k.operation, 'other'), coalesce(k.provider, 'other'),
          coalesce(k.model, 'other'), coalesce(k.status, 'other'),
          count(*), coalesce(sum(f.token_count), 0),
          coalesce(sum(f.processing_time_ms), 0)
        FROM folded f LEFT JOIN kept k
          USING (operation, provider, model, status)
        GROUP BY 1, 2, 3, 4, 5
        ON CONFLICT (day, operation, provider, model, status) DO UPDATE SET
          calls = total.calls + excluded.calls,
          tokens = total.tokens + excluded.tokens,
          processing_ms = total.processing_ms + excluded.processing_ms
      )
      SELECT count(*)::int AS rows FROM gone`);
    result.rows += rows;
    result.days += 1;
  }
  return result;
}
