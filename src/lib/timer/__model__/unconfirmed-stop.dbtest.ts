/**
 * A saved stop whose confirmation was cut off is sent again from the offline
 * queue: the real store and replay against the real procedures. Another device
 * ends up stopped, there is one entry, and a late or repeated confirmation
 * leaves a newer timer alone. Runs ONLY with TT_DB_TESTS=1.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drainQueue, type ReplayApi } from "@/lib/offline/replay";
import type { Fixture, ModelCaller } from "./world";

vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_o: unknown, fn: () => unknown) => fn()),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  captureEvent: vi.fn(),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));

const ENABLED = process.env.TT_DB_TESTS === "1";
const HOUR = 3_600_000;

type Deps = {
  world: typeof import("./world");
  db: typeof import("@/lib/db").db;
  schema: typeof import("@/lib/db/schema");
  cron: typeof import("@/app/api/cron/timer-cleanup/route").GET;
  queue: typeof import("@/stores/offlineQueueStore");
};
let d: Deps;

describe.skipIf(!ENABLED)("a saved stop that is not confirmed", () => {
  let fx: Fixture;
  /** Two devices of the same user. */
  let web: ModelCaller;
  let other: ModelCaller;

  beforeAll(async () => {
    process.env.CRON_SECRET ||= "model-cron-secret";
    d = {
      world: await import("./world"),
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
      cron: (await import("@/app/api/cron/timer-cleanup/route")).GET,
      queue: await import("@/stores/offlineQueueStore"),
    };
  });

  const start = async (caller: ModelCaller, startedAt: number) => {
    const res = await caller.timerSync.sync({
      isRunning: true,
      startTime: startedAt,
      sessionStartTime: startedAt,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
      clientOpId: randomUUID(),
    });
    expect(res.success).toBe(true);
  };
  const row = async () => {
    const r = await d.world.readTimerRow(fx.userId);
    if (!r) throw new Error("no timer row");
    return r;
  };
  const claim = async (caller: ModelCaller) => {
    const res = await caller.timerSync.claimForStop({
      expectedVersion: (await row()).version,
      source: "web",
    });
    if (!res.success || !res.sessionId) throw new Error("claim failed");
    return {
      version: res.version,
      sessionId: res.sessionId,
      stopId: res.stopId,
    };
  };
  const items = () => d.queue.useOfflineQueueStore.getState().items;
  /** Saves the timer; the confirmation is cut off before the server sees it. */
  const stopWithoutConfirm = async () => {
    const startedAt = Date.now() - HOUR;
    await start(web, startedAt);
    const stop = await claim(web);
    await web.time.create({
      projectId: fx.targets.B.projectId,
      description: "Timer",
      hours: 1,
      date: new Date(startedAt).toISOString().slice(0, 10),
      startTime: new Date(startedAt).toISOString(),
      endTime: new Date(startedAt + HOUR).toISOString(),
      fromTimer: true,
      clientEntryId: randomUUID(),
      timerSessionId: stop.sessionId,
      stopId: stop.stopId,
    });
    await expect(
      d.queue.sendStopConfirm(stop, () =>
        Promise.reject(new TypeError("Failed to fetch")),
      ),
    ).rejects.toThrow();
    expect(items()).toHaveLength(1);
    return stop;
  };
  const replay = () => {
    const unused = () => Promise.reject(new Error("only confirms are queued"));
    const api: ReplayApi = {
      syncStart: unused,
      syncState: unused,
      getTimerState: unused,
      claimForStop: unused,
      cancelStop: unused,
      createEntry: unused,
      confirmStop: (version, sessionId, stopId) =>
        web.timerSync.confirmStop({
          version,
          source: "web",
          sessionId,
          stopId,
        }),
    };
    const store = d.queue.useOfflineQueueStore;
    store.getState().retryNow();
    return drainQueue(
      {
        getItems: items,
        setItems: (next) => store.getState().setItems(next),
        setInFlight: () => {},
      },
      api,
    );
  };
  const cleanUp = async () => {
    await d.db
      .update(d.schema.timerStates)
      .set({ intentAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(d.schema.timerStates.userId, fx.userId));
    const res = await d.cron(
      new Request("http://model.test/api/cron/timer-cleanup", {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      }) as never,
    );
    expect(res.status).toBe(200);
  };

  beforeEach(async () => {
    fx = await d.world.seedFixture();
    web = d.world.sessionCaller(fx);
    other = d.world.sessionCaller(fx);
    d.queue.useOfflineQueueStore.setState({
      items: [],
      ownerUserId: fx.userId,
    });
  });

  it("is confirmed when sent again: the other device is stopped, with one entry", async () => {
    await stopWithoutConfirm();
    expect(await other.timerSync.getState()).toMatchObject({
      intent: "stopping",
    });

    expect(await replay()).toMatchObject({ succeeded: 1, failed: 0 });

    expect(items()).toEqual([]);
    expect(await other.timerSync.getState()).toMatchObject({
      isRunning: false,
      intent: null,
      sessionId: null,
      elapsedSeconds: 0,
      baseSeconds: 0,
    });
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
  });

  it("is confirmed even if the row has a newer version", async () => {
    const stop = await stopWithoutConfirm();
    await d.db
      .update(d.schema.timerStates)
      .set({ version: stop.version + 3 })
      .where(eq(d.schema.timerStates.userId, fx.userId));
    await replay();
    expect(await row()).toMatchObject({ intent: null, currentSessionId: null });
  });

  it("changes nothing when the stop is already confirmed", async () => {
    const stop = await stopWithoutConfirm();
    // The first call reached the server, and only the answer was lost
    await web.timerSync.confirmStop({ ...stop, source: "web" });
    const before = await row();
    expect(await replay()).toMatchObject({ succeeded: 1, failed: 0 });
    expect(await row()).toEqual(before);
    expect(items()).toEqual([]);
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
  });

  it.each(["running", "being stopped"])(
    "leaves a newer timer alone while it is %s",
    async (state) => {
      await stopWithoutConfirm();
      await cleanUp();
      await start(other, Date.now() - 60_000);
      if (state === "being stopped") await claim(other);
      const before = await row();

      expect(await replay()).toMatchObject({ succeeded: 1, failed: 0 });

      expect(items()).toEqual([]);
      expect(await row()).toEqual(before);
      expect(before.currentSessionId).not.toBeNull();
      const sessions = await d.world.readSessions(fx.userId);
      expect(
        sessions.find((s) => s.id === before.currentSessionId)?.status,
      ).toBe(state === "running" ? "running" : "stopping");
      expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
    },
  );
});
