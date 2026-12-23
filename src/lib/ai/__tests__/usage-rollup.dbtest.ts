/** Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md). */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { aiProcessingLogs, aiUsageDaily } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { rollUpAiUsage } from "../usage-rollup";

const now = new Date("2026-12-22T03:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

const SECRET = "Hemmelig-Kunde-ApS";

function logRow(account: Account, createdAt: Date, values: object = {}) {
  return {
    userId: account.userId,
    organizationId: account.orgId,
    sourceType: "email",
    sourceId: `${SECRET}-id`,
    operation: "parse_email",
    model: "gpt-4o-mini",
    inputData: { subject: SECRET, from: `x@${SECRET}` },
    outputData: { title: SECRET },
    userOverride: { title: SECRET },
    errorMessage: SECRET,
    status: "success",
    tokenCount: 100,
    processingTimeMs: 10,
    createdAt,
    ...values,
  };
}

const insertLogs = (rows: object[]) =>
  db.insert(aiProcessingLogs).values(rows as never);

/** Totals per day, from the log or from the anonymous table. */
const logTotals = () =>
  db.execute(sql`
    select created_at::date::text as day, count(*)::int as calls,
      coalesce(sum(token_count), 0)::int as tokens,
      coalesce(sum(processing_time_ms), 0)::int as ms
    from ai_processing_logs
    where created_at < ${daysAgo(90).toISOString()}::timestamptz at time zone 'UTC'
    group by 1 order by 1`);
const dailyTotals = () =>
  db.execute(sql`
    select day::text as day, sum(calls)::int as calls,
      sum(tokens)::int as tokens, sum(processing_ms)::int as ms
    from ai_usage_daily group by 1 order by 1`);

describe.skipIf(process.env.TT_DB_TESTS !== "1")("rollUpAiUsage", () => {
  let accounts: Account[];

  beforeEach(async () => {
    await db.delete(aiProcessingLogs);
    await db.delete(aiUsageDaily);
    accounts = await Promise.all(
      Array.from({ length: 5 }, () => seedAccount()),
    );
  });

  it("leaves nothing identifying for rows older than 90 days, and the same daily totals", async () => {
    const [a, b] = accounts;
    await insertLogs([
      logRow(a, daysAgo(200)),
      logRow(a, daysAgo(200), { tokenCount: 35, processingTimeMs: 4 }),
      logRow(b, daysAgo(200), { status: "error", tokenCount: null }),
      logRow(a, daysAgo(120), { model: SECRET, processingTimeMs: null }),
      logRow(a, daysAgo(120), { operation: "categorize", tokenCount: 7 }),
      logRow(b, daysAgo(91)),
      logRow(a, daysAgo(89)),
      logRow(a, daysAgo(1)),
    ]);
    const before = await logTotals();
    expect(before).toHaveLength(3);

    const result = await rollUpAiUsage(db, { now });

    expect(result).toEqual({ rows: 6, days: 3, unfinished: false });
    expect(await logTotals()).toHaveLength(0);
    expect(await dailyTotals()).toEqual(before);
    // Newer rows are untouched
    const left = await db.select().from(aiProcessingLogs);
    expect(left).toHaveLength(2);
    expect(left[0].inputData).toMatchObject({ subject: SECRET });

    const dump = JSON.stringify(await db.select().from(aiUsageDaily));
    for (const value of [SECRET, a.userId, b.userId, a.orgId, b.orgId]) {
      expect(dump).not.toContain(value);
    }
    const columns = await db.execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_name = 'ai_usage_daily' order by 1`);
    expect(columns.map((c) => c.name)).toEqual([
      "calls",
      "day",
      "model",
      "operation",
      "processing_ms",
      "provider",
      "status",
      "tokens",
    ]);
  });

  /** The day's rows as "operation provider model status: calls". */
  const dailyRows = async () =>
    (await db.select().from(aiUsageDaily))
      .map(
        (r) =>
          `${r.operation} ${r.provider} ${r.model} ${r.status}: ${r.calls}`,
      )
      .sort();

  it("names a value only when at least five customers share it", async () => {
    await insertLogs([
      ...accounts.map((x) => logRow(x, daysAgo(100))),
      // One customer with many calls is still one customer
      ...Array.from({ length: 9 }, () =>
        logRow(accounts[0], daysAgo(100), { model: "claude-haiku-4-5" }),
      ),
      // A model name the customer typed, also when many use it
      ...accounts.map((x) =>
        logRow(x, daysAgo(100), { model: "ft:gpt-4o:acme::1" }),
      ),
    ]);
    await rollUpAiUsage(db, { now });
    expect(await dailyRows()).toEqual([
      "parse_email openai gpt-4o-mini success: 5",
      "parse_email other other success: 14",
    ]);
  });

  it("keeps no operation or status of a day with fewer than five customers", async () => {
    await insertLogs([
      logRow(accounts[0], daysAgo(100), { operation: "quick_classify" }),
      ...accounts
        .slice(0, 4)
        .map((x) => logRow(x, daysAgo(100), { status: "error" })),
    ]);
    await rollUpAiUsage(db, { now });
    expect(await dailyRows()).toEqual(["other other other other: 5"]);
  });

  it("names nothing when only four customers share the day's one row", async () => {
    await insertLogs(accounts.slice(0, 4).map((x) => logRow(x, daysAgo(100))));
    await rollUpAiUsage(db, { now });
    expect(await dailyRows()).toEqual(["other other other other: 4"]);
  });

  it("hides a single customer's call among the smallest named group", async () => {
    const sixth = await seedAccount();
    await insertLogs([
      ...[...accounts, sixth].map((x) => logRow(x, daysAgo(100))),
      ...accounts.map((x) =>
        logRow(x, daysAgo(100), { operation: "parse_time_entry" }),
      ),
      logRow(accounts[0], daysAgo(100), { operation: "quick_classify" }),
    ]);
    const before = await logTotals();
    await rollUpAiUsage(db, { now });
    expect(await dailyRows()).toEqual([
      "other other other other: 6",
      "parse_email openai gpt-4o-mini success: 6",
    ]);
    expect(await dailyTotals()).toEqual(before);
  });

  it("can run again, and adds late rows to the day's totals", async () => {
    await insertLogs([logRow(accounts[0], daysAgo(100))]);
    await rollUpAiUsage(db, { now });
    expect(await rollUpAiUsage(db, { now })).toEqual({
      rows: 0,
      days: 0,
      unfinished: false,
    });
    await insertLogs([logRow(accounts[1], daysAgo(100))]);
    await rollUpAiUsage(db, { now });
    expect(await dailyTotals()).toMatchObject([
      { calls: 2, tokens: 200, ms: 20 },
    ]);
  });

  it("stops when the time is up, and the next run finishes", async () => {
    await insertLogs(
      [100, 101, 102].map((d) => logRow(accounts[0], daysAgo(d))),
    );
    expect(await rollUpAiUsage(db, { now, timeLimitMs: 0 })).toEqual({
      rows: 0,
      days: 0,
      unfinished: true,
    });
    expect(await db.$count(aiProcessingLogs)).toBe(3);
    expect((await rollUpAiUsage(db, { now })).rows).toBe(3);
  });

  it("runs in the nightly clean-up and is written to its run log", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await insertLogs([
      logRow(accounts[0], new Date(Date.now() - 95 * 86_400_000)),
      logRow(accounts[0], new Date()),
    ]);
    const { GET } = await import("@/app/api/cron/webhook-cleanup/route");
    const response = await GET(
      new Request("http://localhost/api/cron/webhook-cleanup", {
        headers: { authorization: "Bearer test-secret" },
      }),
    );
    expect(response.status).toBe(200);
    expect(await db.$count(aiProcessingLogs)).toBe(1);
    const [log] = await db.execute<{ rows: number }>(sql`
      select (metadata->'aiUsage'->>'rows')::int as rows
      from cron_job_logs where job_name = 'webhook-cleanup'
      order by started_at desc limit 1`);
    expect(log.rows).toBe(1);
    vi.unstubAllEnvs();
  });
});
