/** Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md). */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { cronJobLogs } from "@/lib/db/schema";
import { CRON_HEARTBEAT_MS, startCronHeartbeat } from "../heartbeat";
import { CRON_RUN_STALE_AFTER_MS, startCronRun } from "../run-guard";

const row = async (id: string) =>
  (await db.select().from(cronJobLogs).where(eq(cronJobLogs.id, id)))[0];

describe.skipIf(process.env.TT_DB_TESTS !== "1")("a long cron run", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is not started twice while it reports in, and is when it stops", async () => {
    const job = `long-${randomUUID()}`;
    const startedAt = new Date(Date.now() - 2 * CRON_RUN_STALE_AFTER_MS);
    const first = await startCronRun(job, startedAt);
    expect(first).not.toBeNull();

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = startCronHeartbeat(first as string);
    vi.advanceTimersByTime(CRON_HEARTBEAT_MS);
    await vi.waitFor(async () =>
      expect((await row(first as string)).metadata).toHaveProperty(
        "heartbeatAt",
      ),
    );
    stop();

    const now = new Date();
    expect(await startCronRun(job, now)).toBeNull();
    const later = new Date(now.getTime() + CRON_RUN_STALE_AFTER_MS + 5000);
    expect(await startCronRun(job, later)).not.toBeNull();
  });

  it("does not touch the result of a finished run", async () => {
    const id = (await startCronRun(`done-${randomUUID()}`, new Date())) ?? "";
    await db
      .update(cronJobLogs)
      .set({ status: "success", metadata: { rows: 3 } })
      .where(eq(cronJobLogs.id, id));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = startCronHeartbeat(id);
    vi.advanceTimersByTime(CRON_HEARTBEAT_MS);
    stop();
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 200));
    expect((await row(id)).metadata).toEqual({ rows: 3 });
  });
});
