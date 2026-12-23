/**
 * Stop-protokollen med server-udstedt stop-id (#1340) mod rigtig Postgres:
 * confirm, cancel og gem gælder kun det claim, id'et kom fra. Klienter uden
 * id virker som før.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */

import { eq, sql } from "drizzle-orm";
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

type Deps = {
  db: typeof import("@/lib/db").db;
  schema: typeof import("@/lib/db/schema");
  world: typeof import("./world");
};
let d: Deps;

describe.skipIf(!ENABLED)("server-udstedt stop-id (#1340)", () => {
  let fx: Fixture;
  /** To web-faner hos samme bruger deler server, men ikke stop-id. */
  let web: ModelCaller;
  let startedAt: number;

  beforeAll(async () => {
    d = {
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
      world: await import("./world"),
    };
  });

  const row = async () => {
    const r = await d.world.readTimerRow(fx.userId);
    if (!r) throw new Error("ingen timerrække");
    return r;
  };
  const start = async () => {
    startedAt = Date.now() - 30 * 60_000;
    const res = await web.timerSync.sync({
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
      clientOpId: crypto.randomUUID(),
    });
    expect(res.success).toBe(true);
  };
  const claim = async () => {
    const res = await web.timerSync.claimForStop({
      expectedVersion: (await row()).version,
      source: "web",
    });
    if (!res.success || !res.sessionId) throw new Error("claim fejlede");
    return { ...res, sessionId: res.sessionId };
  };
  const create = (stop: { sessionId: string; stopId?: string }) =>
    web.time.create({
      projectId: fx.targets.B.projectId,
      description: "Timer",
      hours: 0.5,
      date: new Date(startedAt).toISOString().slice(0, 10),
      startTime: new Date(startedAt).toISOString(),
      endTime: new Date(startedAt + 30 * 60_000).toISOString(),
      fromTimer: true,
      clientEntryId: crypto.randomUUID(),
      timerSessionId: stop.sessionId,
      stopId: stop.stopId,
    });
  /** Som timer-cleanup efter 5 min: claimet er væk, sessionen er pauset. */
  const park = () =>
    d.db
      .update(d.schema.timerStates)
      .set({
        isRunning: false,
        startTime: null,
        elapsedSeconds: 1800,
        baseSeconds: 1800,
        intent: null,
        intentAt: null,
        intentFrom: null,
        version: sql`${d.schema.timerStates.version} + 1`,
      })
      .where(eq(d.schema.timerStates.userId, fx.userId));

  beforeEach(async () => {
    fx = await d.world.seedFixture();
    web = d.world.sessionCaller(fx);
    await start();
  });

  it("to faner stopper samme session: kun det aktuelle claim kan gemme, bekræfte og annullere", async () => {
    const a = await claim();
    await park();
    const b = await claim();
    expect(b.sessionId).toBe(a.sessionId);
    expect(b.stopId).not.toBe(a.stopId);
    const before = await row();

    const stale = {
      version: b.version,
      source: "web" as const,
      sessionId: a.sessionId,
      stopId: a.stopId,
    };
    expect(await web.timerSync.confirmStop(stale)).toMatchObject({
      success: false,
      reason: "stop_mismatch",
    });
    expect(await web.timerSync.cancelStop(stale)).toMatchObject({
      success: false,
      reason: "stop_mismatch",
    });
    await expect(create(a)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await row()).toEqual(before);
    expect(await d.world.readEntries(fx.userId)).toHaveLength(0);

    await create(b);
    expect(
      await web.timerSync.confirmStop({ ...stale, stopId: b.stopId }),
    ).toMatchObject({ success: true });
    expect((await row()).currentSessionId).toBeNull();

    // A prøver igen: sessionen er gemt, og dens post returneres.
    expect(await create(a)).toMatchObject({ deduplicated: true });
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
  });

  it("annullering efter at en ny session er claimet i en anden fane rører den ikke, heller ikke uden sessions-id", async () => {
    const a = await claim();
    await web.timerSync.clear({ source: "web", sessionId: a.sessionId });
    await start();
    const b = await claim();
    expect(b.sessionId).not.toBe(a.sessionId);
    const before = await row();

    for (const call of [
      web.timerSync.cancelStop,
      web.timerSync.confirmStop,
    ] as const) {
      expect(
        await call({ version: b.version, source: "web", stopId: a.stopId }),
      ).toMatchObject({ success: false, reason: "stop_mismatch" });
    }
    expect(await row()).toEqual(before);
  });

  it("med stop-id bekræftes stoppet, selv om versionen er flyttet", async () => {
    const a = await claim();
    await d.db
      .update(d.schema.timerStates)
      .set({ version: sql`${d.schema.timerStates.version} + 3` })
      .where(eq(d.schema.timerStates.userId, fx.userId));
    await create(a);
    expect(
      await web.timerSync.confirmStop({
        version: a.version,
        source: "web",
        stopId: a.stopId,
      }),
    ).toMatchObject({ success: true });
    expect((await row()).stopId).toBeNull();
  });

  it("et claim, cron'en har parkeret, kan stadig gemmes fra den åbne dialog", async () => {
    const a = await claim();
    await park();
    await create(a);
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
    expect((await row()).currentSessionId).toBeNull();
  });

  it.each(["ugemt", "gemt"])(
    "timer-cleanup fjerner stop-id'et fra et forladt claim (%s)",
    async (kind) => {
      const a = await claim();
      if (kind === "gemt") await create(a);
      await d.db
        .update(d.schema.timerStates)
        .set({ intentAt: new Date(Date.now() - 10 * 60_000) })
        .where(eq(d.schema.timerStates.userId, fx.userId));
      expect((await row()).stopId).toBe(a.stopId);

      process.env.CRON_SECRET ||= "model-cron-secret";
      const { GET } = await import("@/app/api/cron/timer-cleanup/route");
      const res = await GET(
        new Request("http://model.test/api/cron/timer-cleanup", {
          headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
      );
      expect(res.status).toBe(200);
      expect(await row()).toMatchObject({
        intent: null,
        stopId: null,
        currentSessionId: kind === "gemt" ? null : a.sessionId,
      });
    },
  );

  it("annullering efter et gem, hvis svar gik tabt, svarer already_saved og rydder rækken", async () => {
    const a = await claim();
    await create(a);
    expect(
      await web.timerSync.cancelStop({
        version: a.version,
        source: "web",
        sessionId: a.sessionId,
        stopId: a.stopId,
      }),
    ).toMatchObject({ success: false, reason: "already_saved" });
    expect((await row()).intent).toBeNull();
  });

  it("en ældre klient uden stop-id: annullér, gem og bekræft virker som før", async () => {
    const a = await claim();
    expect(
      await web.timerSync.cancelStop({ version: a.version, source: "web" }),
    ).toMatchObject({ success: true });
    const b = await claim();
    await create({ sessionId: b.sessionId });
    expect(
      await web.timerSync.confirmStop({
        version: b.version - 1,
        source: "web",
      }),
    ).toMatchObject({
      success: false,
      reason: "version_mismatch",
      version: b.version,
    });
    expect(
      await web.timerSync.confirmStop({ version: b.version, source: "web" }),
    ).toMatchObject({ success: true });
  });

  it("extensionens procedurer håndhæver samme regel", async () => {
    const ext = d.world.tokenCaller("2.9.1").extension;
    const base = { token: fx.token, source: "extension" as const };
    const claimExt = async () => {
      const res = await ext.claimForStop({
        ...base,
        expectedVersion: (await row()).version,
      });
      if (!res.success || !res.sessionId) throw new Error("claim fejlede");
      return res;
    };
    const a = await claimExt();
    await park();
    const b = await claimExt();
    const stale = { ...base, version: b.version, stopId: a.stopId };
    expect(await ext.confirmStop(stale)).toMatchObject({
      reason: "stop_mismatch",
    });
    expect(await ext.cancelStop(stale)).toMatchObject({
      reason: "stop_mismatch",
    });
    const entry = {
      token: fx.token,
      projectId: fx.targets.B.projectId,
      clientId: fx.targets.B.clientId,
      description: "Timer",
      hours: 0.5,
      date: new Date(startedAt).toISOString().slice(0, 10),
      timerSessionId: b.sessionId ?? undefined,
    };
    await expect(
      ext.createTimeEntry({ ...entry, stopId: a.stopId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await ext.createTimeEntry({ ...entry, stopId: b.stopId });
    expect(await ext.confirmStop({ ...stale, stopId: b.stopId })).toMatchObject(
      { success: true },
    );
    expect(await d.world.readEntries(fx.userId)).toHaveLength(1);
  });
});
