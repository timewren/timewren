/**
 * The stability watch against a pool that is full: one alarm with numbers
 * only, and one message when it is over.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const embeds = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));
vi.mock("@/lib/notifications/admin", async (original) => ({
  ...(await original<object>()),
  sendAdminDiscordEmbed: embeds.send,
}));

import { GET } from "@/app/api/cron/stability-watch/route";
import { db } from "@/lib/db";
import { cronJobLogs, stabilityFindings } from "@/lib/db/schema";
import { sampleDbPressure } from "../db-pressure";
import { runStabilityWatch } from "../run";

const POOL = 20;
const alarms = () =>
  (embeds.send.mock.calls as unknown as [{ title: string }][])
    .map(([embed]) => embed.title)
    .filter((title) => title.includes("Databasen er presset"));
const findings = () =>
  db
    .select()
    .from(stabilityFindings)
    .where(eq(stabilityFindings.detector, "db_pressure"));

/** Opens `count` transactions and returns the function that ends them. */
async function holdTransactions(count: number) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let open = 0;
  let ready = () => {};
  const allOpen = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const done = Promise.all(
    Array.from({ length: count }, () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        if (++open === count) ready();
        await held;
      }),
    ),
  );
  await allOpen;
  return async () => {
    release();
    await done;
  };
}

describe.skipIf(process.env.TT_DB_TESTS !== "1")("database pressure", () => {
  beforeAll(async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    vi.stubEnv("ADMIN_DISCORD_WEBHOOK_URL", "https://discord.invalid/hook");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await db
      .delete(stabilityFindings)
      .where(eq(stabilityFindings.detector, "db_pressure"));
    await db
      .delete(cronJobLogs)
      .where(eq(cronJobLogs.jobName, "stability-watch"));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("measures the age of an open transaction, and nothing when idle", async () => {
    const release = await holdTransactions(1);
    await new Promise((r) => setTimeout(r, 1200));
    const during = await sampleDbPressure();
    await release();
    expect(during).toMatchObject({ busyConnections: 1, poolMax: POOL });
    expect(during.longestTransactionSeconds).toBeGreaterThanOrEqual(1);
    expect(await sampleDbPressure()).toMatchObject({
      busyConnections: 0,
      longestTransactionSeconds: 0,
    });
  });

  it("alarms once on a full pool and closes it afterwards", async () => {
    const release = await holdTransactions(POOL);
    const response = GET(
      new Request("http://localhost/api/cron/stability-watch", {
        headers: { authorization: "Bearer test-secret" },
      }),
    );
    // The run itself has to wait for a connection; the measurement must not.
    await new Promise((r) => setTimeout(r, 1000));
    await release();
    expect((await response).status).toBe(200);

    const [finding] = await findings();
    expect(finding).toMatchObject({ status: "open" });
    expect(finding.sample).toMatchObject({ busyConnections: POOL });
    for (const key of [
      "busyConnections",
      "waitingForLock",
      "longestTransactionSeconds",
      "poolMax",
    ])
      expect(typeof (finding.sample as Record<string, unknown>)[key]).toBe(
        "number",
      );
    expect(JSON.stringify(finding)).not.toMatch(/select/i);
    expect(alarms()).toHaveLength(1);

    await runStabilityWatch(db, { now: new Date(Date.now() + 25 * 60_000) });
    expect(await findings()).toEqual([
      expect.objectContaining({ status: "resolved" }),
    ]);
    expect(alarms()).toHaveLength(2);
    expect(alarms()[1]).toContain("✅");
  });
});
