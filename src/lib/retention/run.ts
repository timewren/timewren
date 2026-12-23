import { sql } from "drizzle-orm";
import type { db as DbClient } from "@/lib/db";
import { affectedRows } from "@/lib/db/affected-rows";
import {
  REFERENCE_DAYS,
  RETENTION_POLICIES,
  type RetentionPolicy,
} from "./policies";

type Db = Pick<typeof DbClient, "execute">;

const BATCH_SIZE = 5000;
const TIME_LIMIT_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionResult {
  /** Rows deleted per table with a period. */
  deleted: Record<string, number>;
  /** Rows older than REFERENCE_DAYS per table without one. Nothing deleted. */
  counted: Record<string, number>;
  /** Tables that failed or were not finished; the next run continues. */
  failed: string[];
  unfinished: string[];
}

/**
 * Deletes rows past their table's period in small batches, each committed on
 * its own, and stops starting new ones when the time is up. Tables without a
 * period are only counted.
 */
export async function runRetention(
  db: Db,
  {
    policies = RETENTION_POLICIES,
    now = new Date(),
    batchSize = BATCH_SIZE,
    timeLimitMs = TIME_LIMIT_MS,
  }: {
    policies?: RetentionPolicy[];
    now?: Date;
    batchSize?: number;
    timeLimitMs?: number;
  } = {},
): Promise<RetentionResult> {
  const result: RetentionResult = {
    deleted: {},
    counted: {},
    failed: [],
    unfinished: [],
  };
  const deadline = Date.now() + timeLimitMs;

  for (const { table, column, days } of policies) {
    if (Date.now() >= deadline) {
      result.unfinished.push(table);
      continue;
    }
    const cutoff = new Date(
      now.getTime() - (days ?? REFERENCE_DAYS) * DAY_MS,
    ).toISOString();
    // The columns are `timestamp` without a zone, in UTC.
    const isOld = sql`${sql.identifier(column)} < (${cutoff}::timestamptz AT TIME ZONE 'UTC')`;
    try {
      if (days === null) {
        const [row] = await db.execute<{ count: number }>(
          sql`SELECT count(*)::int AS count FROM ${sql.identifier(table)} WHERE ${isOld}`,
        );
        result.counted[table] = row.count;
        continue;
      }
      result.deleted[table] = 0;
      for (;;) {
        const rows = affectedRows(
          await db.execute(
            sql`DELETE FROM ${sql.identifier(table)} WHERE ctid IN (
                  SELECT ctid FROM ${sql.identifier(table)} WHERE ${isOld} LIMIT ${batchSize})`,
          ),
        );
        result.deleted[table] += rows;
        if (rows < batchSize) break;
        if (Date.now() >= deadline) {
          result.unfinished.push(table);
          break;
        }
      }
    } catch (error) {
      result.failed.push(table);
      console.error(
        `[Retention] ${table} failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  return result;
}
