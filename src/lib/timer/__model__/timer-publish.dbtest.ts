import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TimerEvent } from "@/lib/realtime";
import type { Fixture, ModelCaller } from "./world";

// Realtime carries every change to the timer row, and only changes.
const published = vi.hoisted(() => [] as TimerEvent[]);
vi.mock("@/lib/realtime", async (original) => ({
  ...(await original<typeof import("@/lib/realtime")>()),
  publishTimerEvent: async (_user: string, _org: string, event: TimerEvent) => {
    published.push(event);
  },
}));

describe.skipIf(process.env.TT_DB_TESTS !== "1")("published events", () => {
  let fx: Fixture;
  let web: ModelCaller;
  let sessionId: string;
  let version: number;
  const startTime = Date.now() - 600_000;

  const write = (over: Record<string, unknown> = {}) =>
    web.timerSync.sync({
      isRunning: true,
      startTime,
      sessionStartTime: startTime,
      elapsedSeconds: 600,
      baseSeconds: 0,
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "Work",
      source: "web",
      isFreshStart: false,
      sessionId,
      ...over,
    });

  beforeEach(async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    fx = await seedFixture();
    web = sessionCaller(fx);
    const start = await write({ isFreshStart: true, sessionId: undefined });
    if (!start.success || !("sessionId" in start) || !start.sessionId)
      throw new Error("start failed");
    sessionId = start.sessionId;
    version = start.version ?? 0;
    published.length = 0;
  });

  const runCron = async () => {
    vi.stubEnv("CRON_SECRET", "cron");
    const { db } = await import("@/lib/db");
    const { cronJobLogs, timerStates } = await import("@/lib/db/schema");
    await db.delete(cronJobLogs);
    await db
      .update(timerStates)
      .set({ intentAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(timerStates.userId, fx.userId));
    const { GET } = await import("@/app/api/cron/timer-cleanup/route");
    const res = await GET(
      new Request("https://app.test/api/cron/timer-cleanup", {
        headers: { authorization: "Bearer cron" },
      }),
    );
    expect(res.status).toBe(200);
    return published.filter((e) => e.userId === fx.userId);
  };

  const claim = async () => {
    const res = await web.timerSync.claimForStop({
      expectedVersion: version,
      source: "web",
      sessionId,
    });
    if (!res.success) throw new Error("claim failed");
    published.length = 0;
    return res;
  };

  it("tells other devices that a stop was cancelled", async () => {
    const claimed = await claim();
    const res = await web.timerSync.cancelStop({
      version: claimed.version,
      source: "web",
      sessionId,
    });
    expect(res.success).toBe(true);
    expect(published).toEqual([
      expect.objectContaining({
        type: "sync",
        isRunning: true,
        projectId: fx.targets.A.projectId,
        description: "Work",
        version: res.version,
      }),
    ]);
  });

  it("tells other devices that an abandoned stop was parked", async () => {
    const claimed = await claim();
    expect(await runCron()).toEqual([
      expect.objectContaining({
        type: "sync",
        isRunning: false,
        projectId: fx.targets.A.projectId,
        version: claimed.version + 1,
      }),
    ]);
  });

  it("tells other devices that a saved but unconfirmed stop was cleared", async () => {
    const claimed = await claim();
    await web.time.create({
      projectId: fx.targets.A.projectId,
      description: "Work",
      hours: 0.17,
      date: new Date().toISOString().slice(0, 10),
      startTime: new Date(startTime).toISOString(),
      endTime: new Date().toISOString(),
      fromTimer: true,
      timerSessionId: sessionId,
    });
    published.length = 0;
    const events = await runCron();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "cleared", isRunning: false });
    expect(events[0].version).toBeGreaterThan(claimed.version);
  });

  it("stays quiet for heartbeats that change nothing", async () => {
    for (let i = 0; i < 4; i++) {
      expect((await write({ elapsedSeconds: 600 + i })).success).toBe(true);
    }
    expect(published).toEqual([]);
  });

  it.each([
    ["project", { projectId: "B" }],
    ["description", { description: "Other work" }],
    ["start", { startTime: startTime - 30_000 }],
    ["added time", { baseSeconds: 30 }],
  ])("publishes a heartbeat with a new %s", async (_what, change) => {
    const over =
      "projectId" in change
        ? {
            projectId: fx.targets.B.projectId,
            clientId: fx.targets.B.clientId,
          }
        : change;
    expect((await write(over)).success).toBe(true);
    expect(published).toHaveLength(1);
  });

  it("publishes a pause and the resume after it", async () => {
    await write({ isRunning: false, startTime: null, baseSeconds: 600 });
    await write({
      isFreshStart: true,
      startTime: Date.now(),
      baseSeconds: 600,
    });
    expect(published.map((e) => e.isRunning)).toEqual([false, true]);
  });
});
