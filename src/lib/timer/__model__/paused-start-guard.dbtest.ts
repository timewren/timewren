/**
 * En start med `refusePaused` må ikke erstatte pauset, ugemt tid. Kører KUN
 * med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
const PAUSED = 7_200;

type Deps = {
  world: typeof import("./world");
  db: typeof import("@/lib/db").db;
  schema: typeof import("@/lib/db/schema");
};
let d: Deps;

describe.skipIf(!ENABLED)("start over a paused timer", () => {
  beforeAll(async () => {
    d = {
      world: await import("./world"),
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
    };
  });

  const startInput = (clientId: string, startTime = Date.now()) => ({
    isRunning: true,
    startTime,
    sessionStartTime: startTime,
    elapsedSeconds: 0,
    baseSeconds: 0,
    projectId: null,
    clientId,
    taskId: null,
    description: "Ny",
    source: "web" as const,
    isFreshStart: true,
  });

  /** Kunde A har 2 timer på pause, som ikke er gemt. */
  async function pausedWorld() {
    const fx = await d.world.seedFixture();
    const timer = d.world.sessionCaller(fx).timerSync;
    const a = fx.targets.A;
    const started = await timer.sync({
      ...startInput(a.clientId, Date.now() - PAUSED * 1_000),
      projectId: a.projectId,
      description: "Pauset",
      clientOpId: randomUUID(),
    });
    const sessionId = (started as { sessionId: string }).sessionId;
    const pause = {
      ...startInput(a.clientId),
      isRunning: false,
      isFreshStart: false,
      startTime: null,
      sessionStartTime: null,
      elapsedSeconds: PAUSED,
      baseSeconds: PAUSED,
      projectId: a.projectId,
      description: "Pauset",
      sessionId,
    };
    expect((await timer.sync(pause)).success).toBe(true);
    const row = await d.world.readTimerRow(fx.userId);
    return { fx, timer, sessionId, pause, row, b: fx.targets.B };
  }

  it.each([
    ["med startnøgle", true],
    ["uden startnøgle", false],
  ])("afvises %s, og pausen er urørt", async (_name, keyed) => {
    const w = await pausedWorld();
    const result = await w.timer.sync({
      ...startInput(w.b.clientId),
      clientOpId: keyed ? randomUUID() : undefined,
      refusePaused: true,
    });
    expect(result).toMatchObject({
      success: false,
      reason: "paused_session",
      version: w.row?.version,
      paused: {
        sessionId: w.sessionId,
        seconds: PAUSED,
        projectId: w.fx.targets.A.projectId,
        clientId: w.fx.targets.A.clientId,
        description: "Pauset",
      },
    });
    expect(await d.world.readTimerRow(w.fx.userId)).toEqual(w.row);
    expect(await d.world.readSessions(w.fx.userId)).toMatchObject([
      { id: w.sessionId, status: "paused" },
    ]);
  });

  it("uden feltet opfører sig som før (installerede klienter)", async () => {
    const w = await pausedWorld();
    const result = await w.timer.sync({
      ...startInput(w.b.clientId),
      clientOpId: randomUUID(),
    });
    expect(result.success).toBe(true);
  });

  it("en pause på en session, der allerede er gemt, blokerer ikke", async () => {
    const w = await pausedWorld();
    await d.db
      .update(d.schema.timerSessions)
      .set({ status: "saved" })
      .where(eq(d.schema.timerSessions.id, w.sessionId));
    const result = await w.timer.sync({
      ...startInput(w.b.clientId),
      clientOpId: randomUUID(),
      refusePaused: true,
    });
    expect(result.success).toBe(true);
  });

  it("pausen kan stadig genoptages", async () => {
    const w = await pausedWorld();
    const result = await w.timer.sync({
      ...w.pause,
      isRunning: true,
      startTime: Date.now(),
      sessionStartTime: Date.now(),
      isFreshStart: true,
      refusePaused: true,
    });
    expect(result).toMatchObject({ success: true, sessionId: w.sessionId });
  });

  it("erstatter netop den session, brugeren har kasseret, uden et clear først", async () => {
    const w = await pausedWorld();
    const result = await w.timer.sync({
      ...startInput(w.b.clientId),
      clientOpId: randomUUID(),
      refusePaused: true,
      discardsSessionId: w.sessionId,
    });
    expect(result.success).toBe(true);
    const sessions = await d.world.readSessions(w.fx.userId);
    expect(sessions.find((s) => s.id === w.sessionId)?.status).toBe(
      "discarded",
    );
  });

  it("afvises, når rækken holder en anden pauset session end den kasserede", async () => {
    const w = await pausedWorld();
    const result = await w.timer.sync({
      ...startInput(w.b.clientId),
      clientOpId: randomUUID(),
      refusePaused: true,
      discardsSessionId: randomUUID(),
    });
    expect(result).toMatchObject({
      success: false,
      reason: "paused_session",
    });
    expect(await d.world.readTimerRow(w.fx.userId)).toEqual(w.row);
  });

  it("samme startnøgle afvises igen, og starter, når pausen er væk", async () => {
    const w = await pausedWorld();
    const input = {
      ...startInput(w.b.clientId),
      clientOpId: randomUUID(),
      refusePaused: true,
    };
    expect((await w.timer.sync(input)).success).toBe(false);
    expect((await w.timer.sync(input)).success).toBe(false);
    await w.timer.clear({ source: "web", sessionId: w.sessionId });
    expect((await w.timer.sync(input)).success).toBe(true);
  });
});
