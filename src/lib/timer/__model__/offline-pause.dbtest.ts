import { describe, expect, it, vi } from "vitest";
import {
  enqueueOp,
  type QueueItem,
  type TimerStatePayload,
} from "@/lib/offline/queue";
import { drainQueue, type ReplayApi } from "@/lib/offline/replay";

// The offline queue's pause and resume against the real timer procedures.
const HOUR = 3_600_000;

describe.skipIf(process.env.TT_DB_TESTS !== "1")("offline pause", () => {
  async function setup() {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { readTimerRow, seedFixture, sessionCaller, SimClock } = await import(
      "./world"
    );
    const clock = new SimClock(Date.now());
    const fx = await seedFixture();
    const web = sessionCaller(fx);
    const startTime = clock.now;
    const start = await web.timerSync.sync({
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
      isFreshStart: true,
    });
    if (!start.success || !("sessionId" in start) || !start.sessionId)
      throw new Error("start failed");
    const { sessionId } = start;
    let items: QueueItem[] = [];
    const api: ReplayApi = {
      syncState: (input) => web.timerSync.sync({ ...input, source: "web" }),
      getTimerState: () => web.timerSync.getStateWithVersion(),
      syncStart: vi.fn(),
      claimForStop: vi.fn(),
      confirmStop: vi.fn(),
      cancelStop: (version, id) =>
        web.timerSync.cancelStop({ version, source: "web", sessionId: id }),
      createEntry: vi.fn(),
    };
    return {
      web,
      sessionId,
      version: start.version ?? 0,
      clock,
      fx,
      startTime,
      row: () => readTimerRow(fx.userId),
      queue: (
        payload: Partial<TimerStatePayload>,
        lostClaimVersion?: number,
      ) => {
        items = enqueueOp(
          items,
          {
            kind: "timer.state",
            opId: crypto.randomUUID(),
            sessionId,
            serverStartTime: startTime,
            knownVersion: start.version ?? null,
            lostClaimVersion,
            payload: {
              isRunning: false,
              startTime: null,
              sessionStartTime: startTime,
              baseSeconds: 3600,
              projectId: fx.targets.A.projectId,
              clientId: fx.targets.A.clientId,
              taskId: null,
              description: "Work",
              keepDetails: true,
              ...payload,
            },
          },
          Date.now(),
        );
      },
      drain: () =>
        drainQueue(
          {
            getItems: () => items,
            setItems: (next) => {
              items = next;
            },
            setInFlight: () => {},
          },
          api,
        ),
    };
  }

  it("has 3,600 paused seconds after a pause at 1 hour and a reconnect at 2", async () => {
    const t = await setup();
    t.clock.advance(HOUR);
    t.queue({});
    t.clock.advance(HOUR);
    expect((await t.drain()).succeeded).toBe(1);
    expect(await t.row()).toMatchObject({
      isRunning: false,
      baseSeconds: 3600,
    });

    // and continues from there when resumed offline later
    t.queue({ isRunning: true, startTime: t.clock.now });
    expect((await t.drain()).succeeded).toBe(1);
    const row = await t.row();
    expect(row).toMatchObject({ isRunning: true, baseSeconds: 3600 });
    expect(row?.startTime?.getTime()).toBe(t.clock.now);
  });

  it("wins over the server's own pause of the silent tab", async () => {
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const t = await setup();
    await db
      .update(timerStates)
      .set({
        isRunning: false,
        startTime: null,
        baseSeconds: 30,
        elapsedSeconds: 30,
        lastSyncedFrom: "server_auto_pause",
        version: sql`${timerStates.version} + 1`,
      })
      .where(eq(timerStates.userId, t.fx.userId));
    t.queue({});
    expect((await t.drain()).succeeded).toBe(1);
    expect((await t.row())?.baseSeconds).toBe(3600);
  });

  it("releases our own stop when its answer was lost", async () => {
    const t = await setup();
    t.clock.advance(HOUR);
    const claim = await t.web.timerSync.claimForStop({
      expectedVersion: t.version,
      source: "web",
      sessionId: t.sessionId,
    });
    expect(claim.success).toBe(true);
    t.queue({}, t.version);
    expect(await t.drain()).toMatchObject({ succeeded: 1, events: [] });
    expect(await t.row()).toMatchObject({
      isRunning: false,
      baseSeconds: 3600,
      intent: null,
      currentSessionId: t.sessionId,
    });
  });

  it("skips the break when resumed over a row that still runs", async () => {
    const t = await setup();
    t.clock.advance(HOUR);
    t.queue({});
    t.clock.advance(HOUR);
    t.queue({ isRunning: true, startTime: t.clock.now });
    expect((await t.drain()).succeeded).toBe(1);
    const row = await t.row();
    expect(row).toMatchObject({ isRunning: true, baseSeconds: 3600 });
    expect(row?.startTime?.getTime()).toBe(t.clock.now);
  });
});
