/** Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md). */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { desktopAnalytics, stripeWebhookEvents } from "@/lib/db/schema";
import { RETENTION_POLICIES } from "../policies";
import { runRetention } from "../run";

const now = new Date("2026-12-22T03:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const table = "desktop_analytics";
const policy = (days: number | null) => [{ table, column: "created_at", days }];
const left = async () => {
  const rows = await db.execute<{ event: string }>(
    sql`select event from desktop_analytics order by created_at`,
  );
  return rows.map((r) => r.event);
};

describe.skipIf(process.env.TT_DB_TESTS !== "1")("runRetention", () => {
  beforeEach(async () => {
    await db.delete(desktopAnalytics);
    await db.insert(desktopAnalytics).values(
      [400, 380, 100, 91, 89, 1].map((days) => ({
        event: `d${days}`,
        createdAt: daysAgo(days),
      })) as never,
    );
  });

  it("deletes rows past the period, over several batches, and keeps the rest", async () => {
    const result = await runRetention(db, {
      policies: policy(90),
      now,
      batchSize: 3,
    });
    expect(result).toEqual({
      deleted: { [table]: 4 },
      counted: {},
      failed: [],
      unfinished: [],
    });
    expect(await left()).toEqual(["d89", "d1"]);
  });

  it("only counts a table without a period", async () => {
    const result = await runRetention(db, { policies: policy(null), now });
    expect(result.counted).toEqual({ [table]: 2 });
    expect(result.deleted).toEqual({});
    expect(await left()).toHaveLength(6);
  });

  it("stops when the time is up and says so", async () => {
    const result = await runRetention(db, {
      policies: policy(90),
      now,
      timeLimitMs: 0,
    });
    expect(result.unfinished).toEqual([table]);
    expect(await left()).toHaveLength(6);
  });

  it("goes on after a table that fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runRetention(db, {
      policies: [
        { table: "no_such_table", column: "created_at", days: 1 },
        ...policy(90),
      ],
      now,
    });
    expect(result.failed).toEqual(["no_such_table"]);
    expect(result.deleted[table]).toBe(4);
  });

  it("can read every table in the list, and deletes from none of them yet", async () => {
    const result = await runRetention(db, { now });
    expect(result.failed).toEqual([]);
    expect(Object.keys(result.counted)).toEqual(
      RETENTION_POLICIES.map((p) => p.table),
    );
  });

  it("reports how many rows the nightly clean-up removed", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await db.delete(stripeWebhookEvents);
    await db.insert(stripeWebhookEvents).values(
      [100, 95, 5].map((days) => ({
        stripeEventId: `evt_${days}`,
        eventType: "test",
        createdAt: new Date(Date.now() - days * 86_400_000),
      })) as never,
    );
    const { GET } = await import("@/app/api/cron/webhook-cleanup/route");
    const response = await GET(
      new Request("http://localhost/api/cron/webhook-cleanup", {
        headers: { authorization: "Bearer test-secret" },
      }),
    );
    expect(response.status).toBe(200);
    const [log] = await db.execute<{ removed: number }>(sql`
      select (metadata->>'legacyEventsDeleted')::int as removed
      from cron_job_logs where job_name = 'webhook-cleanup'
      order by started_at desc limit 1`);
    expect(log.removed).toBe(2);
    vi.unstubAllEnvs();
  });
});
