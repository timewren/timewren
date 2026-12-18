import { randomUUID } from "node:crypto";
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

type Deps = {
  world: typeof import("./world");
  db: typeof import("@/lib/db").db;
  schema: typeof import("@/lib/db/schema");
};
let d: Deps;

describe.skipIf(!ENABLED)("timer discard", () => {
  beforeAll(async () => {
    d = {
      world: await import("./world"),
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
    };
  });

  it("rejects a keyless sync that would clear another device's timer", async () => {
    const fx = await d.world.seedFixture();
    const timer = d.world.sessionCaller(fx).timerSync;
    const empty = {
      isRunning: false,
      startTime: null,
      sessionStartTime: null,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: null,
      clientId: null,
      taskId: null,
      description: "",
    };
    const now = Date.now();
    const started = await timer.sync({
      ...empty,
      source: "extension",
      isFreshStart: true,
      isRunning: true,
      startTime: now,
      sessionStartTime: now,
    });
    expect(started.success).toBe(true);
    const before = await d.world.readTimerRow(fx.userId);
    expect(before?.currentSessionId).toBeTruthy();
    expect((await timer.sync(empty)).success).toBe(false);
    expect(await d.world.readTimerRow(fx.userId)).toEqual(before);
  });

  it.each([
    { version: 7, sessionId: null, matches: true },
    { version: 8, sessionId: null, matches: false },
    { version: 7, sessionId: randomUUID(), matches: false },
  ])(
    "clears only the original legacy pause ($version, $sessionId)",
    async ({ version, sessionId, matches }) => {
      const fx = await d.world.seedFixture();
      await d.db.insert(d.schema.timerStates).values({
        userId: fx.userId,
        isRunning: false,
        elapsedSeconds: 120,
        baseSeconds: 120,
        currentSessionId: sessionId,
        version,
      });
      const timer = d.world.sessionCaller(fx).timerSync;
      const result = await timer.clear({
        source: "web",
        legacyPauseVersion: 7,
      });
      expect(result.success).toBe(matches);
      expect(await d.world.readTimerRow(fx.userId)).toMatchObject({
        elapsedSeconds: matches ? 0 : 120,
        baseSeconds: matches ? 0 : 120,
        version: matches ? version + 1 : version,
        currentSessionId: sessionId,
      });
    },
  );
});
