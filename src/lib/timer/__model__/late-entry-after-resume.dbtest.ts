/**
 * A stop whose entry reaches the server late: the network is away for more than
 * five minutes, the cleanup parks the stop as paused with its time on it, and
 * the user resumes the timer before the entry arrives. The time of the entry
 * must not stay on the timer, where the next stop would save it again, and no
 * other time may disappear. Runs ONLY with TT_DB_TESTS=1.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const MIN = 60_000;
/** Time on the timer at the stop. */
const SAVED = 3_600;

type Deps = {
  world: typeof import("./world");
  db: typeof import("@/lib/db").db;
  schema: typeof import("@/lib/db/schema");
  cron: typeof import("@/app/api/cron/timer-cleanup/route").GET;
  desktop: typeof import("@/lib/trpc/routers/ext/entries").extEntriesRouter;
};
let d: Deps;

describe.skipIf(!ENABLED)("an entry that arrives after the resume", () => {
  let fx: Fixture;
  let caller: ModelCaller;

  beforeAll(async () => {
    process.env.CRON_SECRET ||= "model-cron-secret";
    // Loaded by the first call from a device, which takes seconds
    await import("@/lib/trpc/routers/ext/web-router-shape");
    d = {
      world: await import("./world"),
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
      cron: (await import("@/app/api/cron/timer-cleanup/route")).GET,
      desktop: (await import("@/lib/trpc/routers/ext/entries"))
        .extEntriesRouter,
    };
  });
  beforeEach(async () => {
    fx = await d.world.seedFixture();
    caller = d.world.sessionCaller(fx);
  });

  const row = async () => {
    const r = await d.world.readTimerRow(fx.userId);
    if (!r) throw new Error("no timer row");
    return r;
  };
  const write = async (over: Record<string, unknown>) => {
    const res = await caller.timerSync.sync({
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "Arbejde",
      source: "web",
      elapsedSeconds: 0,
      sessionStartTime: null,
      startTime: null,
      isRunning: true,
      baseSeconds: 0,
      ...over,
    } as never);
    expect(res).toMatchObject({ success: true });
    return res as { sessionId: string };
  };
  const claim = async (sessionId: string) => {
    const res = await caller.timerSync.claimForStop({
      expectedVersion: (await row()).version,
      source: "web",
      sessionId,
    });
    if (!res.success) throw new Error("claim failed");
    return res;
  };
  /** The cleanup parks the pending stop, as if it is more than 5 minutes old. */
  const park = async (stoppedAt: number) => {
    await d.db
      .update(d.schema.timerStates)
      .set({ intentAt: new Date(stoppedAt) })
      .where(eq(d.schema.timerStates.userId, fx.userId));
    const response = await d.cron(
      new Request("http://model.test/api/cron/timer-cleanup", {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      }) as never,
    );
    expect(response.status).toBe(200);
  };
  /** When the log says that the stop was parked. */
  const parkedAt = (at: number) =>
    d.db
      .update(d.schema.timerEvents)
      .set({ createdAt: new Date(at) })
      .where(
        and(
          eq(d.schema.timerEvents.userId, fx.userId),
          eq(d.schema.timerEvents.event, "cron_park"),
        ),
      );
  /** One hour is stopped; the entry is stuck on the device; the stop is parked. */
  const parkedStop = async () => {
    const startedAt = Date.now() - 70 * MIN;
    const { sessionId } = await write({
      startTime: startedAt,
      sessionStartTime: startedAt,
      isFreshStart: true,
      clientOpId: randomUUID(),
    });
    const { stopId } = await claim(sessionId);
    await park(startedAt + SAVED * 1000);
    expect(await row()).toMatchObject({
      isRunning: false,
      baseSeconds: SAVED,
      currentSessionId: sessionId,
    });
    // Parked just before the resume, not at the same moment
    await parkedAt(Date.now() - 330_000);
    return { sessionId, stopId, startedAt };
  };
  const resume = (sessionId: string, runSeconds: number, baseSeconds = SAVED) =>
    write({
      startTime: Date.now() - runSeconds * 1000,
      baseSeconds,
      elapsedSeconds: baseSeconds + runSeconds,
      sessionId,
      // As the clients send a resume; without it this is a heartbeat
      isFreshStart: true,
    });
  const saveLate = (
    stop: Awaited<ReturnType<typeof parkedStop>>,
    hours = SAVED / 3600,
    withStopId = true,
  ) =>
    caller.time.create({
      projectId: fx.targets.B.projectId,
      description: "Arbejde",
      hours,
      date: new Date(stop.startedAt).toISOString().slice(0, 10),
      startTime: new Date(stop.startedAt).toISOString(),
      endTime: new Date(stop.startedAt + hours * 3_600_000).toISOString(),
      fromTimer: true,
      clientEntryId: randomUUID(),
      timerSessionId: stop.sessionId,
      ...(withStopId && { stopId: stop.stopId }),
    });
  const onTimer = async () => {
    const r = await row();
    return (
      (r.baseSeconds ?? 0) +
      (r.isRunning && r.startTime
        ? Math.round((Date.now() - r.startTime.getTime()) / 1000)
        : 0)
    );
  };
  /** The timer runs in real time while the test does. */
  const near = (actual: number, expected: number) =>
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(30);

  it.each([{ withStopId: true }, { withStopId: false }])(
    "saves the same hour once (stop id sent: $withStopId)",
    async ({ withStopId }) => {
      const stop = await parkedStop();
      await resume(stop.sessionId, 300);
      await saveLate(stop, 1, withStopId);

      const running = await row();
      expect(running.isRunning).toBe(true);
      expect(running.currentSessionId).not.toBe(stop.sessionId);
      near(await onTimer(), 300);

      // The next stop saves what the server says is on the timer.
      const next = running.currentSessionId ?? "";
      const seconds = await onTimer();
      const second = await claim(next);
      const start = new Date(second.session.startedAt);
      await caller.time.create({
        projectId: fx.targets.B.projectId,
        description: "Arbejde",
        hours: seconds / 3600,
        date: start.toISOString().slice(0, 10),
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + seconds * 1000).toISOString(),
        fromTimer: true,
        clientEntryId: randomUUID(),
        timerSessionId: next,
        stopId: second.stopId,
      });
      const entries = await d.world.readEntries(fx.userId);
      expect(entries).toHaveLength(2);
      const total = entries.reduce((sum, e) => sum + Number(e.hours), 0);
      expect(total).toBeGreaterThan(1.05);
      expect(total).toBeLessThan(1.12);
    },
  );

  it.each([0.5, 2])(
    "takes off the time of the stop, also when the entry was saved as %s hours",
    async (hours) => {
      const stop = await parkedStop();
      await resume(stop.sessionId, 300);
      await saveLate(stop, hours);
      near(await onTimer(), 300);
    },
  );

  it("keeps time the user added after the stop", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 300, SAVED + 1_800);
    await saveLate(stop);
    near(await onTimer(), 2_100);
  });

  it("keeps all running time when the user cut time from the parked timer", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 300, SAVED - 600);
    await saveLate(stop);
    near(await onTimer(), 300);
  });

  it("takes the time off a timer that carries it in its start", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, SAVED + 300, 0);
    await saveLate(stop);
    const after = await onTimer();
    expect(after).toBeGreaterThanOrEqual(300);
    expect(after).toBeLessThan(SAVED);
  });

  it("keeps the new time when the timer was paused again", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 300);
    await write({
      isRunning: false,
      baseSeconds: SAVED + 300,
      elapsedSeconds: SAVED + 300,
      sessionId: stop.sessionId,
    });
    await saveLate(stop);
    const paused = await row();
    expect(paused.isRunning).toBe(false);
    expect(paused.elapsedSeconds).toBe(300);
    expect(paused.baseSeconds).toBe(300);
    expect(paused.currentSessionId).not.toBe(stop.sessionId);
    expect(paused.currentSessionId).not.toBeNull();
  });

  it("clears the parked timer when it was not resumed", async () => {
    const stop = await parkedStop();
    await saveLate(stop);
    expect(await row()).toMatchObject({
      isRunning: false,
      baseSeconds: 0,
      elapsedSeconds: 0,
      currentSessionId: null,
    });
  });

  it("does not let the device put the saved time back", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 300);
    await saveLate(stop);
    const stale = await caller.timerSync.sync({
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "Arbejde",
      source: "web",
      isRunning: true,
      startTime: Date.now() - 300_000,
      sessionStartTime: null,
      baseSeconds: SAVED,
      elapsedSeconds: SAVED + 300,
      sessionId: stop.sessionId,
    } as never);
    expect(stale.success).toBe(false);
    near(await onTimer(), 300);
  });

  /** The parked stop is resumed, runs five minutes and is stopped again. */
  const secondStop = async (stop: Awaited<ReturnType<typeof parkedStop>>) => {
    // Eight minutes ago, so the second stop lies after it
    await parkedAt(Date.now() - 8 * MIN);
    await resume(stop.sessionId, 300);
    return claim(stop.sessionId);
  };
  const saveSecond = (
    stop: Awaited<ReturnType<typeof parkedStop>>,
    end = Date.now(),
  ) =>
    caller.time.create({
      projectId: fx.targets.B.projectId,
      description: "Arbejde",
      hours: (SAVED + 300) / 3600,
      date: new Date(stop.startedAt).toISOString().slice(0, 10),
      startTime: new Date(end - (SAVED + 300) * 1000).toISOString(),
      endTime: new Date(end).toISOString(),
      fromTimer: true,
      clientEntryId: randomUUID(),
      timerSessionId: stop.sessionId,
    });

  it("clears a timer parked twice when the entry holds all of its time", async () => {
    const stop = await parkedStop();
    await secondStop(stop);
    // The stop lies six minutes back; its run started before that
    await d.db
      .update(d.schema.timerStates)
      .set({ startTime: new Date(Date.now() - 11 * MIN) })
      .where(eq(d.schema.timerStates.userId, fx.userId));
    await park(Date.now() - 6 * MIN);
    expect((await row()).elapsedSeconds).toBe(SAVED + 300);
    await saveSecond(stop, Date.now() - 6 * MIN);
    expect(await row()).toMatchObject({
      isRunning: false,
      baseSeconds: 0,
      elapsedSeconds: 0,
      currentSessionId: null,
    });
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
  });

  it("leaves the time to the pending stop when the first entry has no stop id", async () => {
    const stop = await parkedStop();
    await secondStop(stop);
    // Refused with an error the client shows; the pending stop holds the hour
    await expect(saveLate(stop, 1, false)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await saveSecond(stop);
    const entries = await d.world.readEntries(fx.userId);
    expect(entries).toHaveLength(1);
    expect(Number(entries[0].hours)).toBeCloseTo(1.08, 2);
  });

  it("removes nothing when it is unknown what the stop held", async () => {
    const stop = await parkedStop();
    await d.db
      .delete(d.schema.timerEvents)
      .where(eq(d.schema.timerEvents.userId, fx.userId));
    await resume(stop.sessionId, 300);
    await saveLate(stop);
    near(await onTimer(), SAVED + 300);
  });

  type Stop = Awaited<ReturnType<typeof parkedStop>>;
  const entry = (stop: Stop, hours = SAVED / 3600, end?: number) => {
    const endTime = end ?? stop.startedAt + hours * 3_600_000;
    return {
      projectId: fx.targets.B.projectId,
      description: "Arbejde",
      hours,
      date: new Date(stop.startedAt).toISOString().slice(0, 10),
      startTime: new Date(endTime - hours * 3_600_000).toISOString(),
      endTime: new Date(endTime).toISOString(),
      clientEntryId: randomUUID(),
      timerSessionId: stop.sessionId,
    };
  };
  /** The call each released client makes from its queue. */
  const CLIENTS: Record<
    string,
    (e: ReturnType<typeof entry>, stop: Stop) => Promise<{ id: string }>
  > = {
    // The save dialog of the timer: the end is not sent
    "web dialog": ({ startTime: _start, endTime: _end, ...e }, { stopId }) =>
      caller.time.create({ ...e, fromTimer: true, stopId }),
    web: (e, { stopId }) =>
      caller.time.create({ ...e, fromTimer: true, stopId }),
    // Sends no stop id and uses the session as its key
    "desktop 0.2.35": (e, stop) =>
      d.desktop
        .createCaller({
          session: null,
          db: d.db,
          headers: new Headers({ "x-timetrack-client": "desktop/0.2.35" }),
        } as never)
        .create({
          token: fx.token,
          organizationId: fx.orgId,
          data: { ...e, clientEntryId: stop.sessionId, fromTimer: true },
        }),
    "extension 2.9.1": (e, { stopId }) =>
      d.world.tokenCaller("2.9.1").extension.createTimeEntry({
        ...e,
        token: fx.token,
        organizationId: fx.orgId,
        clientId: fx.targets.B.clientId,
        prepaidPackageId: null,
        stopId,
      } as never) as Promise<{ id: string }>,
    // Sends no stop id
    "mobile 1.0.2": (e) =>
      d.world
        .sessionCaller(fx, { "x-timetrack-client": "mobile/1.0.2+8" })
        .time.create({ ...e, fromTimer: true, offlineReplay: true }),
  };
  /** The log as 0.47.3 writes it, without the id of the stop. */
  const oldLog = () =>
    d.db
      .update(d.schema.timerEvents)
      .set({ detail: sql`${d.schema.timerEvents.detail} - 'stopId'` })
      .where(
        and(
          eq(d.schema.timerEvents.userId, fx.userId),
          eq(d.schema.timerEvents.event, "cron_park"),
        ),
      );
  const hoursSaved = async () =>
    (await d.world.readEntries(fx.userId)).reduce(
      (sum, e) => sum + Number(e.hours),
      0,
    );

  describe.each(Object.keys(CLIENTS))("sent by %s", (client) => {
    it.each([{ logged: "now" }, { logged: "by 0.47.3" }])(
      "keeps only the new time on a running timer (parked $logged)",
      async ({ logged }) => {
        const stop = await parkedStop();
        if (logged !== "now") await oldLog();
        await resume(stop.sessionId, 300);
        await CLIENTS[client](entry(stop), stop);
        near(await onTimer(), 300);
        expect(await hoursSaved()).toBe(1);
      },
    );

    it("keeps the new time on a timer paused again", async () => {
      const stop = await parkedStop();
      await resume(stop.sessionId, 300);
      await write({
        isRunning: false,
        baseSeconds: SAVED + 300,
        elapsedSeconds: SAVED + 300,
        sessionId: stop.sessionId,
      });
      await CLIENTS[client](entry(stop), stop);
      near(await onTimer(), 300);
      expect(await hoursSaved()).toBe(1);
    });

    it("takes the time off once when the entry is sent twice", async () => {
      const stop = await parkedStop();
      await resume(stop.sessionId, 300);
      const e = entry(stop);
      const first = await CLIENTS[client](e, stop);
      const again = await CLIENTS[client](e, stop);
      expect(again.id).toBe(first.id);
      near(await onTimer(), 300);
      expect(await hoursSaved()).toBe(1);
    });
  });

  it("takes the time off once when two devices save the same stop at once", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 300);
    const saved = await Promise.all([
      CLIENTS.web(entry(stop), stop),
      CLIENTS["mobile 1.0.2"](entry(stop), stop),
      CLIENTS["extension 2.9.1"](entry(stop), stop),
    ]);
    expect(new Set(saved.map((s) => s.id)).size).toBe(1);
    near(await onTimer(), 300);
    expect(await hoursSaved()).toBe(1);
  });

  it("does not let another tab or device pause or stop the saved session", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 300);
    await CLIENTS.web(entry(stop), stop);
    const stale = await caller.timerSync.sync({
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "Arbejde",
      source: "web",
      isRunning: false,
      startTime: null,
      sessionStartTime: null,
      baseSeconds: SAVED + 300,
      elapsedSeconds: SAVED + 300,
      sessionId: stop.sessionId,
    } as never);
    expect(stale.success).toBe(false);
    const other = await d.world.tokenCaller("2.9.1").extension.claimForStop({
      token: fx.token,
      expectedVersion: (await row()).version,
      source: "extension",
      sessionId: stop.sessionId,
    } as never);
    expect(other.success).toBe(false);
    expect((await row()).isRunning).toBe(true);
    near(await onTimer(), 300);
  });

  describe.each([
    { client: "web" },
    { client: "web dialog" },
    { client: "web dialog", logged: "by 0.47.3" },
    { client: "desktop 0.2.35" },
  ])(
    "two entries of one timer in the queue of $client (parked $logged)",
    ({ client, logged }) => {
      /** Stopped at 1 h, resumed, stopped again at 1 h 5 min; both parked. */
      const twoParked = async () => {
        const stop = await parkedStop();
        const second = await secondStop(stop);
        await d.db
          .update(d.schema.timerStates)
          .set({ startTime: new Date(Date.now() - 11 * MIN) })
          .where(eq(d.schema.timerStates.userId, fx.userId));
        const end = Date.now() - 6 * MIN;
        await park(end);
        expect((await row()).elapsedSeconds).toBe(SAVED + 300);
        if (logged) await oldLog();
        return {
          first: () => CLIENTS[client](entry(stop), stop),
          second: () =>
            CLIENTS[client](entry(stop, (SAVED + 300) / 3600, end), {
              ...stop,
              stopId: second.stopId,
            }),
        };
      };

      it("keeps the time after the first stop when it arrives first", async () => {
        const queue = await twoParked();
        await queue.first();
        await queue.second();
        expect(await hoursSaved()).toBe(1);
        near(await onTimer(), 300);
      });

      it("leaves nothing when the second stop arrives first", async () => {
        const queue = await twoParked();
        await queue.second();
        await queue.first();
        expect(await hoursSaved()).toBeCloseTo(1.08, 2);
        expect(await onTimer()).toBe(0);
      });
    },
  );

  it("takes each stop off its own timer when it happens twice in a row", async () => {
    const stop = await parkedStop();
    await resume(stop.sessionId, 900);
    await CLIENTS.web(entry(stop), stop);
    const next = (await row()).currentSessionId ?? "";
    const { stopId } = await claim(next);
    const end = Date.now() - 6 * MIN;
    await park(end);
    const held = (await row()).baseSeconds ?? 0;
    near(held, 540);
    await resume(next, 120, held);
    await CLIENTS.web(entry({ ...stop, sessionId: next }, 0.15, end), {
      ...stop,
      sessionId: next,
      stopId,
    });
    near(await onTimer(), 120);
    expect(await hoursSaved()).toBeCloseTo(1.15, 2);
  });

  describe("a stop the phone made without network, so the server never got it", () => {
    const client = "mobile 1.0.2";
    /** Stopped after an hour; paused from the web five minutes later. */
    const unclaimed = async () => {
      const startedAt = Date.now() - 80 * MIN;
      const { sessionId } = await write({
        startTime: startedAt,
        sessionStartTime: startedAt,
        isFreshStart: true,
        clientOpId: randomUUID(),
      });
      await write({
        isRunning: false,
        baseSeconds: SAVED + 300,
        elapsedSeconds: SAVED + 300,
        sessionId,
      });
      return { sessionId, startedAt, stopId: undefined } as unknown as Stop;
    };

    it("is not saved again after pause and resume on the web", async () => {
      const stop = await unclaimed();
      await resume(stop.sessionId, 300, SAVED + 300);
      await CLIENTS[client](entry(stop), stop);
      // The new five minutes, and the five until the pause on the web
      near(await onTimer(), 600);
      expect((await row()).isRunning).toBe(true);
      expect(await hoursSaved()).toBe(1);
    });

    it("keeps the new time when the timer was paused again", async () => {
      const stop = await unclaimed();
      await resume(stop.sessionId, 300, SAVED + 300);
      await write({
        isRunning: false,
        baseSeconds: SAVED + 600,
        elapsedSeconds: SAVED + 600,
        sessionId: stop.sessionId,
      });
      await CLIENTS[client](entry(stop), stop);
      near(await onTimer(), 600);
      expect((await row()).currentSessionId).not.toBe(stop.sessionId);
    });

    it("never takes off more than the entry holds", async () => {
      const stop = await unclaimed();
      await resume(stop.sessionId, 300, SAVED + 300);
      await CLIENTS[client](
        {
          ...entry(stop, 0.5),
          startTime: new Date(stop.startedAt + SAVED * 500).toISOString(),
          endTime: new Date(stop.startedAt + SAVED * 1000).toISOString(),
        },
        stop,
      );
      near(await onTimer(), SAVED / 2 + 600);
    });

    it("keeps the time after the entry when the timer was only paused", async () => {
      const stop = await unclaimed();
      await CLIENTS[client](entry(stop), stop);
      const paused = await row();
      expect(paused.isRunning).toBe(false);
      near(await onTimer(), 300);
    });

    it("keeps a timer that was never paused, as before", async () => {
      const startedAt = Date.now() - 65 * MIN;
      const { sessionId } = await write({
        startTime: startedAt,
        sessionStartTime: startedAt,
        isFreshStart: true,
        clientOpId: randomUUID(),
      });
      const stop = { sessionId, startedAt } as Stop;
      await CLIENTS[client](entry(stop), stop);
      // The phone clears it by this start (clearOwnSession in the app)
      expect((await row()).startTime?.getTime()).toBe(startedAt);
      near(await onTimer(), 65 * 60);
    });
  });

  describe("a stop on the phone without network, and a later stop on the web", () => {
    const client = "mobile 1.0.2";
    const HOUR = 60 * MIN;
    /** Started 8.00, stopped on the phone 10.00, stopped on the web 12.00. */
    const twoDevices = async () => {
      const startedAt = Date.now() - 4 * HOUR - 6 * MIN;
      const { sessionId } = await write({
        startTime: startedAt,
        sessionStartTime: startedAt,
        isFreshStart: true,
        clientOpId: randomUUID(),
      });
      const { stopId } = await claim(sessionId);
      const stop = { sessionId, startedAt, stopId };
      return {
        stop,
        parkFourHours: async () => {
          await park(startedAt + 4 * HOUR);
          expect((await row()).baseSeconds).toBe(4 * 3600);
          await parkedAt(Date.now() - 330_000);
        },
        phone: () => CLIENTS[client](entry(stop, 2), stop),
      };
    };

    it("keeps the time after the phone's stop on a running timer", async () => {
      const { stop, parkFourHours, phone } = await twoDevices();
      await parkFourHours();
      await resume(stop.sessionId, 300, 4 * 3600);
      await phone();
      near(await onTimer(), 2 * 3600 + 300);
    });

    it("keeps it on a timer paused again", async () => {
      const { stop, parkFourHours, phone } = await twoDevices();
      await parkFourHours();
      await resume(stop.sessionId, 300, 4 * 3600);
      await write({
        isRunning: false,
        baseSeconds: 4 * 3600 + 300,
        elapsedSeconds: 4 * 3600 + 300,
        sessionId: stop.sessionId,
      });
      await phone();
      near(await onTimer(), 2 * 3600 + 300);
    });

    it("keeps it on a timer that was not resumed", async () => {
      const { parkFourHours, phone } = await twoDevices();
      await parkFourHours();
      await phone();
      near(await onTimer(), 2 * 3600);
    });

    it("keeps it when the log is gone", async () => {
      const { parkFourHours, phone } = await twoDevices();
      await parkFourHours();
      await d.db
        .delete(d.schema.timerEvents)
        .where(eq(d.schema.timerEvents.userId, fx.userId));
      await phone();
      near(await onTimer(), 2 * 3600);
    });

    it("leaves all of it to the web's stop while that is being saved", async () => {
      const { stop, phone } = await twoDevices();
      await expect(phone()).rejects.toMatchObject({ code: "CONFLICT" });
      const saved = await CLIENTS.web(entry(stop, 4), stop);
      expect(await hoursSaved()).toBe(4);
      // The phone tries again and gets the entry that holds its time
      await d.db
        .update(d.schema.timerStates)
        .set({ intent: null, intentAt: null, intentFrom: null })
        .where(eq(d.schema.timerStates.userId, fx.userId));
      expect((await phone()).id).toBe(saved.id);
      expect(await hoursSaved()).toBe(4);
    });
  });

  it("clears a paused timer the phone saves as a whole", async () => {
    const stop = await parkedStop();
    await oldLog();
    await resume(stop.sessionId, 300);
    await write({
      isRunning: false,
      baseSeconds: SAVED + 300,
      elapsedSeconds: SAVED + 300,
      sessionId: stop.sessionId,
    });
    // savePausedTime in the app: no start, end or stop id
    const { startTime: _start, endTime: _end, ...e } = entry(stop, 1.08);
    await d.world
      .sessionCaller(fx, { "x-timetrack-client": "mobile/1.0.2+8" })
      .time.create({ ...e, fromTimer: true });
    expect(await onTimer()).toBe(0);
  });

  it("leaves the time to the web's second stop when an older entry has no stop id", async () => {
    const startedAt = Date.now() - 4 * 60 * MIN - 6 * MIN;
    const { sessionId } = await write({
      startTime: startedAt,
      sessionStartTime: startedAt,
      isFreshStart: true,
      clientOpId: randomUUID(),
    });
    const first = await claim(sessionId);
    await park(startedAt + 4 * 60 * MIN);
    const { stopId } = await claim(sessionId);
    const stop = { sessionId, startedAt, stopId: first.stopId };
    // One hour from the queue of the desktop, stopped without network
    await expect(
      CLIENTS["desktop 0.2.35"](entry(stop, 1), stop),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await CLIENTS["web dialog"](entry(stop, 4), { ...stop, stopId });
    expect(await hoursSaved()).toBe(4);
  });

  it("still saves the phone's own stop from its queue while it is pending", async () => {
    const startedAt = Date.now() - 60 * MIN;
    const { sessionId } = await write({
      startTime: startedAt,
      sessionStartTime: startedAt,
      isFreshStart: true,
      clientOpId: randomUUID(),
    });
    const { stopId } = await claim(sessionId);
    const stop = { sessionId, startedAt, stopId };
    await CLIENTS["mobile 1.0.2"](entry(stop), stop);
    expect(await hoursSaved()).toBe(1);
  });

  it.each(Object.keys(CLIENTS))(
    "never takes off more than an entry from %s holds when only a later stop is known",
    async (client) => {
      const stop = await parkedStop();
      await secondStop(stop);
      const end = Date.now() - 6 * MIN;
      await d.db
        .update(d.schema.timerStates)
        .set({ startTime: new Date(Date.now() - 11 * MIN) })
        .where(eq(d.schema.timerStates.userId, fx.userId));
      await d.db
        .delete(d.schema.timerEvents)
        .where(eq(d.schema.timerEvents.userId, fx.userId));
      await park(end);
      await parkedAt(Date.now() - 330_000);
      await resume(stop.sessionId, 300, SAVED + 300);
      await CLIENTS[client](entry(stop, 0.5), stop);
      expect(await onTimer()).toBeGreaterThanOrEqual(SAVED + 600 - 1800);
      expect(await hoursSaved()).toBe(0.5);
    },
  );
});
