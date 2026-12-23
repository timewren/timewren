import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fixture, ModelCaller, SimClock } from "./world";

// A stop tells when the timer was paused, whoever paused it.
const HOUR = 3_600_000;

describe.skipIf(process.env.TT_DB_TESTS !== "1")("pause time at stop", () => {
  let fx: Fixture;
  let web: ModelCaller;
  let clock: SimClock;
  let startTime: number;
  let sessionId: string;

  const write = (over: Record<string, unknown> = {}) =>
    web.timerSync.sync({
      isRunning: true,
      startTime,
      sessionStartTime: startTime,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "Work",
      source: "web",
      sessionId,
      ...over,
    });
  const pause = (seconds: number) =>
    write({
      isRunning: false,
      startTime: null,
      sessionStartTime: null,
      elapsedSeconds: seconds,
      baseSeconds: seconds,
    });
  const claim = async () => {
    const { version } = await web.timerSync.getState();
    const res = await web.timerSync.claimForStop({
      expectedVersion: version,
      source: "web",
      sessionId,
    });
    if (!res.success) throw new Error(`claim failed: ${res.reason}`);
    return res;
  };
  const cancel = (version: number) =>
    web.timerSync.cancelStop({ version, source: "web", sessionId });
  const at = (hours: number) =>
    new Date(startTime + hours * HOUR).toISOString();

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const world = await import("./world");
    clock = new world.SimClock(Date.now());
    fx = await world.seedFixture();
    web = world.sessionCaller(fx);
    startTime = clock.now;
    const start = await write({ isFreshStart: true, sessionId: undefined });
    if (!start.success || !("sessionId" in start) || !start.sessionId)
      throw new Error("start failed");
    sessionId = start.sessionId;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("is when the work ended, also when the pause was sent later", async () => {
    clock.advance(5 * HOUR);
    await pause(3 * 3600);
    clock.advance(HOUR);
    const first = await claim();
    expect(first.session.pausedAt).toBe(at(3));

    // Closed without saving, and stopped again
    await cancel(first.version);
    clock.advance(HOUR);
    expect((await web.timerSync.getState()).isRunning).toBe(false);
    expect((await claim()).session.pausedAt).toBe(at(3));
  });

  it("is the last pause after a resume", async () => {
    clock.advance(HOUR);
    await pause(3600);
    clock.advance(HOUR);
    const resumed = await write({
      isFreshStart: true,
      startTime: clock.now,
      baseSeconds: 3600,
      elapsedSeconds: 3600,
    });
    expect(resumed.success).toBe(true);
    const running = await claim();
    expect(running.session.pausedAt).toBeNull();
    await cancel(running.version);

    clock.advance(2 * HOUR);
    await pause(3 * 3600);
    expect((await claim()).session.pausedAt).toBe(at(4));
  });

  it("is known when the browser extension paused the timer", async () => {
    const { tokenCaller } = await import("./world");
    clock.advance(2 * HOUR);
    await tokenCaller().extension.updateTimerState({
      token: fx.token,
      isRunning: false,
      startTime: null,
      elapsedSeconds: 2 * 3600,
      baseSeconds: 2 * 3600,
      sessionId,
    });
    clock.advance(HOUR);
    expect((await claim()).session.pausedAt).toBe(at(2));
  });

  it("comes with the time counted until then", async () => {
    clock.advance(HOUR);
    const running = await claim();
    expect(running.session.pausedSeconds).toBeNull();
    await cancel(running.version);
    await pause(3600);
    clock.advance(HOUR);
    expect((await claim()).session.pausedSeconds).toBe(3600);
  });

  it("moves back when idle time is cut from the paused timer", async () => {
    clock.advance(3 * HOUR);
    await pause(3 * 3600);
    clock.advance(HOUR);
    await pause(2.5 * 3600);
    expect((await claim()).session.pausedAt).toBe(at(2.5));
  });

  it("is the time of the stop when the cron parked it", async () => {
    clock.advance(2 * HOUR);
    await claim();
    clock.advance(HOUR);
    vi.stubEnv("CRON_SECRET", "cron");
    const { GET } = await import("@/app/api/cron/timer-cleanup/route");
    const res = await GET(
      new Request("https://app.test/api/cron/timer-cleanup", {
        headers: { authorization: "Bearer cron" },
      }),
    );
    expect(res.status).toBe(200);
    clock.advance(HOUR);
    expect((await claim()).session).toMatchObject({
      pausedAt: at(2),
      pausedSeconds: 2 * 3600,
    });
  });

  it("is unknown when no event tells", async () => {
    const { db } = await import("@/lib/db");
    const { timerEvents } = await import("@/lib/db/schema");
    clock.advance(HOUR);
    await pause(3600);
    await db.delete(timerEvents).where(eq(timerEvents.userId, fx.userId));
    expect((await claim()).session.pausedAt).toBeNull();
  });
});
