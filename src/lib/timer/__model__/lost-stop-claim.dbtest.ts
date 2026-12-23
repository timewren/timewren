/**
 * Et online-stop, hvis claim ikke fik svar, afspilles fra offline-køen mod de
 * rigtige procedurer og den rigtige oprydning. Uanset om claimet landede, skal
 * det give netop én post. Kører KUN med TT_DB_TESTS=1.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { enqueueOp, type QueueItem } from "@/lib/offline/queue";
import { drainQueue, type ReplayApi } from "@/lib/offline/replay";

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
};
let d: Deps;

async function park(userId: string) {
  await d.db
    .update(d.schema.timerStates)
    .set({ intentAt: new Date(Date.now() - 10 * 60_000) })
    .where(eq(d.schema.timerStates.userId, userId));
  const response = await d.cron(
    new Request("http://model.test/api/cron/timer-cleanup", {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }) as never,
  );
  expect(response.status).toBe(200);
}

describe.skipIf(!ENABLED)("stop whose claim got no reply", () => {
  beforeAll(async () => {
    process.env.CRON_SECRET ||= "model-cron-secret";
    d = {
      world: await import("./world"),
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
      cron: (await import("@/app/api/cron/timer-cleanup/route")).GET,
    };
  });

  it.each([
    { claim: "never arrived", timer: "running" },
    { claim: "landed", timer: "running" },
    { claim: "parked by the cron", timer: "running" },
    { claim: "never arrived", timer: "paused" },
    { claim: "landed", timer: "paused" },
    { claim: "parked by the cron", timer: "paused" },
  ])("$claim, $timer timer: exactly one entry", async ({ claim, timer }) => {
    const fx = await d.world.seedFixture();
    const caller = d.world.sessionCaller(fx);
    const start = Date.now() - HOUR;
    const target = {
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "Arbejde",
      source: "web" as const,
    };
    const started = await caller.timerSync.sync({
      ...target,
      isRunning: true,
      startTime: start,
      sessionStartTime: start,
      elapsedSeconds: 0,
      baseSeconds: 0,
      isFreshStart: true,
      clientOpId: randomUUID(),
    });
    const sessionId = (started as { sessionId: string }).sessionId;
    if (timer === "paused") {
      const paused = await caller.timerSync.sync({
        ...target,
        isRunning: false,
        startTime: null,
        sessionStartTime: null,
        elapsedSeconds: 3_600,
        baseSeconds: 3_600,
        sessionId,
      });
      expect(paused.success).toBe(true);
    }
    const version = (await d.world.readTimerRow(fx.userId))?.version ?? 0;
    if (claim !== "never arrived") {
      const landed = await caller.timerSync.claimForStop({
        expectedVersion: version,
        source: "web",
        sessionId,
      });
      expect(landed.success).toBe(true);
    }
    if (claim === "parked by the cron") await park(fx.userId);

    let items: QueueItem[] = enqueueOp(
      [],
      {
        kind: "timer.stop",
        opId: randomUUID(),
        sessionStartTime: start,
        // Fanens egen starttid, som ikke behøver at være serverens
        serverStartTime: timer === "running" ? start - 5_000 : null,
        sessionId,
        knownVersion: version,
        serverKnown: true,
        claiming: true,
        lostClaimVersion: version,
        // Timeren ved stoppet: intet her må ligne en genoptagelse
        claimingFrom: {
          startTime: timer === "running" ? start - 5_000 : null,
          seconds: 3_600,
          version,
        },
        entry: {
          projectId: fx.targets.B.projectId,
          description: "Arbejde",
          hours: 1,
          date: new Date(start).toISOString().slice(0, 10),
          startTime: new Date(start).toISOString(),
          endTime: new Date(start + HOUR).toISOString(),
          fromTimer: true,
          timerSessionId: sessionId,
        },
      },
      Date.now(),
    );
    const api: ReplayApi = {
      syncStart: () => Promise.reject(new Error("no start in the queue")),
      syncState: () => Promise.reject(new Error("no pause in the queue")),
      getTimerState: () => caller.timerSync.getStateWithVersion(),
      claimForStop: (expectedVersion, id) =>
        caller.timerSync.claimForStop({
          expectedVersion,
          source: "web",
          sessionId: id,
        }),
      confirmStop: (v, id) =>
        caller.timerSync.confirmStop({
          version: v,
          source: "web",
          sessionId: id,
        }),
      cancelStop: () => Promise.reject(new Error("no pause in the queue")),
      createEntry: (entry) => caller.time.create(entry),
    };
    const result = await drainQueue(
      {
        getItems: () => items,
        setItems: (next) => {
          items = next;
        },
        setInFlight: () => {},
      },
      api,
    );

    expect(result).toMatchObject({ succeeded: 1, failed: 0, events: [] });
    expect(items).toEqual([]);
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
    expect(await d.world.readTimerRow(fx.userId)).toMatchObject({
      isRunning: false,
      baseSeconds: 0,
      elapsedSeconds: 0,
      intent: null,
    });
  });
});
