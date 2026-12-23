/**
 * A job that never reached the cron sidecar has no log row at all. The watch
 * must still alarm once the grace period has passed (#530).
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const embeds = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));
vi.mock("@/lib/notifications/admin", async (original) => ({
  ...(await original<object>()),
  sendAdminDiscordEmbed: embeds.send,
}));

import { db } from "@/lib/db";
import { cronJobLogs, stabilityFindings } from "@/lib/db/schema";
import { runStabilityWatch } from "../run";

const JOB = "daily-digest";
const FINGERPRINT = `cron_stale:${JOB}`;
const alarms = () =>
  (embeds.send.mock.calls as unknown as [{ description: string }][]).filter(
    ([embed]) => embed.description.includes(JOB),
  );
const finding = async () =>
  (
    await db
      .select()
      .from(stabilityFindings)
      .where(and(eq(stabilityFindings.fingerprint, FINGERPRINT)))
  )[0];

describe.skipIf(process.env.TT_DB_TESTS !== "1")("cron job never run", () => {
  beforeAll(async () => {
    vi.stubEnv("ADMIN_DISCORD_WEBHOOK_URL", "https://discord.invalid/hook");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await db
      .delete(stabilityFindings)
      .where(eq(stabilityFindings.detector, "cron_stale"));
    await db.delete(cronJobLogs).where(eq(cronJobLogs.jobName, JOB));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("stays quiet during the grace period and alarms after it", async () => {
    const start = Date.now();
    const at = (hours: number) => new Date(start + hours * 3_600_000);

    await runStabilityWatch(db, { now: at(0) });
    await runStabilityWatch(db, { now: at(47) });
    expect(await finding()).toMatchObject({ severity: "info" });
    expect(alarms()).toHaveLength(0);

    await runStabilityWatch(db, { now: at(49) });
    expect(await finding()).toMatchObject({
      severity: "warning",
      status: "open",
    });
    expect(alarms()).toHaveLength(1);
  });
});
