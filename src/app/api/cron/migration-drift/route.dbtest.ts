/**
 * The migration-drift job against real, migrated Postgres. The age of an
 * "ahead" period comes from the job's own rows in cron_job_logs, so the filter
 * and the order of that query decide whether the notice is ever sent;
 * route.test.ts mocks the query. Only the Discord call is replaced here.
 *
 * Runs only with TT_DB_TESTS=1 and a DATABASE_URL to a throwaway database with
 * the repo schema (see docs/testing/timer-model-tests.md).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { toUtcSql } from "@/lib/time/db-timestamp";

const { send } = vi.hoisted(() => ({ send: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/admin", () => ({ sendAdminDiscordEmbed: send }));

const ENABLED = process.env.TT_DB_TESTS === "1";
const SECRET = "dbtest-cron-secret";
const JOB = "migration-drift";
const EXPECTED = JSON.parse(
  readFileSync(join(process.cwd(), "drizzle/meta/_journal.json"), "utf8"),
).entries.length as number;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

let client: postgres.Sql;

async function logRun(job: string, startedAt: Date, applied: number) {
  await client`INSERT INTO cron_job_logs (job_name, status, started_at, metadata)
    VALUES (${job}, 'success', ${toUtcSql(startedAt)}::timestamp,
      ${client.json({ expected: EXPECTED, applied, queryError: null })})`;
}

async function run() {
  const { GET } = await import("./route");
  const res = await GET(
    new Request("http://localhost/api/cron/migration-drift", {
      headers: { authorization: `Bearer ${SECRET}` },
    }),
  );
  expect(await res.json()).toMatchObject({ success: true, jobName: JOB });
  const [row] = await client`SELECT metadata FROM cron_job_logs
    WHERE job_name = ${JOB} ORDER BY started_at DESC LIMIT 1`;
  return row.metadata;
}

beforeAll(async () => {
  if (!ENABLED) return;
  process.env.CRON_SECRET = SECRET;
  process.env.ADMIN_DISCORD_WEBHOOK_URL = "https://discord.invalid/webhook";
  client = postgres(process.env.DATABASE_URL as string, { max: 1 });
});

afterAll(async () => {
  await client?.end();
});

it.skipIf(!ENABLED)(
  "reads the age from its own newest runs and sends one notice",
  async () => {
    // A newer migration than this image knows (this file has its own database).
    await client`INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
      VALUES ('dbtest-ahead', ${Date.now()})`;
    const aheadSince = hoursAgo(30);
    // Not in time order, so only ORDER BY can put the newest run first.
    await logRun(JOB, hoursAgo(10), EXPECTED + 1);
    await logRun(JOB, hoursAgo(31), EXPECTED);
    await logRun(JOB, hoursAgo(1), EXPECTED + 1);
    await logRun(JOB, aheadSince, EXPECTED + 1);
    // Another job's row would end the period if the filter let it in.
    await logRun("dbtest-other-job", hoursAgo(2), EXPECTED);

    expect(await run()).toMatchObject({
      drift: -1,
      aheadSince: aheadSince.toISOString(),
      aheadNoticeSent: true,
    });
    expect(send).toHaveBeenCalledTimes(1);

    // The next run finds the notice in the row withCronLogging wrote.
    expect(await run()).toMatchObject({
      aheadSince: aheadSince.toISOString(),
      aheadNoticeSent: false,
    });
    expect(send).toHaveBeenCalledTimes(1);
  },
);
