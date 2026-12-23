import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

/**
 * REST-vagterne (`POST /api/v1/timer`, openapi.ts): `expectedVersion` og
 * `expectedStartTime` gælder på alle skrivninger, ikke kun heartbeats. En
 * forsinket pause med en gammel version må ikke pause en nyere session med
 * den gamle tid. Kroppen går gennem samme mapping som ruten.
 */
const ENABLED = process.env.TT_DB_TESTS === "1";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

it.skipIf(!ENABLED)(
  "en forsinket REST-pause med gammel version eller start rammer ikke en ny session",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { restTimerSyncInput } = await import("@/lib/api/timer-guards");
    vi.setSystemTime(new Date("2026-12-21T08:00:00Z"));
    const fx = await seedFixture();
    const api = sessionCaller(fx);
    const web = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const row = () =>
      db.query.timerStates.findFirst({
        where: eq(timerStates.userId, fx.userId),
      });

    // 1. Integrationen starter session 1 over REST og husker version + start
    const t1 = Date.now();
    const s1 = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        startTime: t1,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        isFreshStart: true,
      }),
    );
    expect(s1.success).toBe(true);
    const v1 = (s1 as { version: number }).version;

    // 2. Web starter en ny session 20 min senere
    vi.setSystemTime(new Date(t1 + 20 * 60_000));
    const t2 = Date.now();
    const s2 = await web.timerSync.sync({
      isRunning: true,
      startTime: t2,
      sessionStartTime: t2,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
    });
    expect(s2.success).toBe(true);
    const before = await row();
    expect(before?.isRunning).toBe(true);

    // 3. Integrationens pause af session 1 lander først nu (gammel version)
    const late = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: false,
        startTime: null,
        elapsedSeconds: 600,
        expectedVersion: v1,
      }),
    );
    expect(late).toMatchObject({
      success: false,
      reason: "version_conflict",
    });
    // Samme med kun den forventede start
    const lateByStart = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: false,
        startTime: null,
        elapsedSeconds: 600,
        expectedStartTime: t1,
      }),
    );
    expect(lateByStart).toMatchObject({
      success: false,
      reason: "version_conflict",
    });
    // En opdatering af den kørende timer (uden isFreshStart) med den gamle
    // start: sessionen kører ikke længere (rest.mdx beskriver forskellen)
    const lateUpdate = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        startTime: t1,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1,
      }),
    );
    expect(lateUpdate).toMatchObject({
      success: false,
      reason: "not_running",
      sessionMismatch: true,
    });
    const after = await row();
    expect(after?.isRunning).toBe(true);
    expect(after?.version).toBe(before?.version);
    expect(after?.startTime?.getTime()).toBe(before?.startTime?.getTime());
    expect(after?.clientId).toBe(fx.targets.B.clientId);

    // 4. Med den aktuelle version og start lander pausen som før
    const ok = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: false,
        startTime: null,
        elapsedSeconds: 60,
        expectedVersion: after?.version,
        expectedStartTime: t2,
      }),
    );
    expect(ok.success).toBe(true);
    expect((await row())?.isRunning).toBe(false);
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);

it.skipIf(!ENABLED)(
  "en genoptagelse og en første start respekterer angivne vagter",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { restTimerSyncInput } = await import("@/lib/api/timer-guards");
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    const fx = await seedFixture();
    const api = sessionCaller(fx);
    const row = () =>
      db.query.timerStates.findFirst({
        where: eq(timerStates.userId, fx.userId),
      });

    // Første start med en version der ikke findes: ingen række oprettes
    const phantom = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        isFreshStart: true,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedVersion: 99,
      }),
    );
    expect(phantom).toMatchObject({
      success: false,
      reason: "version_conflict",
    });
    expect(await row()).toBeUndefined();

    // Session 1 startes, kører 10 min og pauses
    const t1 = Date.now();
    const s1 = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        startTime: t1,
        isFreshStart: true,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
      }),
    );
    expect(s1.success).toBe(true);
    vi.setSystemTime(new Date(t1 + 10 * 60_000));
    const paused = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: false,
        startTime: null,
        elapsedSeconds: 600,
        baseSeconds: 600,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1,
      }),
    );
    expect(paused.success).toBe(true);
    const pausedRow = await row();
    expect(pausedRow?.isRunning).toBe(false);

    // Genoptagelse med session 1's start lander, selv om den pausede række
    // ingen start har (matches mod sessionens start)
    vi.setSystemTime(new Date(t1 + 15 * 60_000));
    const resumed = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        startTime: Date.now(),
        baseSeconds: 600,
        isFreshStart: true,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1,
      }),
    );
    expect(resumed.success).toBe(true);
    expect((await row())?.currentSessionId).toBe(pausedRow?.currentSessionId);

    // Samme kilde starter senere en NY session 2 på kunde B
    vi.setSystemTime(new Date(t1 + 30 * 60_000));
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
    const s2 = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        startTime: Date.now(),
        isFreshStart: true,
        projectId: fx.targets.B.projectId,
        clientId: fx.targets.B.clientId,
      }),
    );
    expect(s2.success).toBe(true);
    const before = await row();

    // En forsinket genoptagelse af session 1 (gammel start) rammer ikke 2
    const lateResume = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        startTime: Date.now(),
        baseSeconds: 600,
        isFreshStart: true,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1,
      }),
    );
    expect(lateResume).toMatchObject({
      success: false,
      reason: "version_conflict",
    });
    const after = await row();
    expect(after?.version).toBe(before?.version);
    expect(after?.baseSeconds).toBe(before?.baseSeconds);
    expect(after?.clientId).toBe(fx.targets.B.clientId);
    expect(after?.currentSessionId).toBe(before?.currentSessionId);
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);

it.skipIf(!ENABLED)(
  "en ny start med en forkert forventet start erstatter ikke den kørende session",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { restTimerSyncInput } = await import("@/lib/api/timer-guards");
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    const fx = await seedFixture();
    const api = sessionCaller(fx);
    const row = () =>
      db.query.timerStates.findFirst({
        where: eq(timerStates.userId, fx.userId),
      });
    const t1000 = Date.now();

    // Uden række: en første start med en forventet start opretter intet
    const orphan = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        isFreshStart: true,
        baseSeconds: 0,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1000,
      }),
    );
    expect(orphan).toMatchObject({
      success: false,
      reason: "version_conflict",
    });
    expect(await row()).toBeUndefined();

    // B kører fra web (samme kilde som REST-kalderen) fra kl. 10.30
    vi.setSystemTime(new Date(t1000 + 30 * 60_000));
    const t1030 = Date.now();
    const b = await api.timerSync.sync({
      isRunning: true,
      startTime: t1030,
      sessionStartTime: t1030,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
    });
    expect(b.success).toBe(true);
    const before = await row();

    // Ny start på A med forventet start kl. 10.00 og uden sessionId
    vi.setSystemTime(new Date(t1030 + 5 * 60_000));
    const wrong = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        isFreshStart: true,
        baseSeconds: 0,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1000,
      }),
    );
    expect(wrong).toMatchObject({
      success: false,
      reason: "version_conflict",
    });
    const after = await row();
    expect(after?.version).toBe(before?.version);
    expect(after?.clientId).toBe(fx.targets.B.clientId);
    expect(after?.currentSessionId).toBe(before?.currentSessionId);

    // Med B's start erstatter den nye start B som før
    const right = await api.timerSync.sync(
      restTimerSyncInput({
        isRunning: true,
        isFreshStart: true,
        baseSeconds: 0,
        projectId: fx.targets.A.projectId,
        clientId: fx.targets.A.clientId,
        expectedStartTime: t1030,
      }),
    );
    expect(right.success).toBe(true);
    const replaced = await row();
    expect(replaced?.clientId).toBe(fx.targets.A.clientId);
    expect(replaced?.currentSessionId).not.toBe(before?.currentSessionId);
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);
