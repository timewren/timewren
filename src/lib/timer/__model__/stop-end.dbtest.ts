/**
 * "Gem til sidste aktivitet" (web): `timerSync.claimForStop` med et
 * eksplicit `endAt`. Serveren validerer det i claimets transaktion — før
 * start, før seneste genoptagelse eller i fremtiden afvises med
 * STOP_END_REJECTED, og claimet rulles tilbage (rækken er uændret). Uden
 * feltet er svaret som før (desktop, mobil, extension).
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */

import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { timerStates } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_o: unknown, fn: () => unknown) => fn()),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  captureEvent: vi.fn(),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));

const enabled = process.env.TT_DB_TESTS === "1";

const HOUR = 3600_000;

/** En løbsk timer: startet for 55 t siden, sidst synket 2 min efter start. */
async function seedRunaway(
  acc: Account,
  opts: { resumedAfterMs?: number; baseSeconds?: number } = {},
) {
  const now = Date.now();
  const sessionStart = new Date(now - 55 * HOUR);
  const segmentStart = new Date(
    sessionStart.getTime() + (opts.resumedAfterMs ?? 0),
  );
  await db.insert(timerStates).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    isRunning: true,
    startTime: segmentStart,
    baseSeconds: opts.baseSeconds ?? 0,
    elapsedSeconds: opts.baseSeconds ?? 0,
    description: "",
    lastSyncedAt: new Date(sessionStart.getTime() + 2 * 60_000),
    lastSyncedFrom: "web",
    version: 1,
  });
  return { sessionStart, segmentStart };
}

async function row(acc: Account) {
  const [r] = await db
    .select()
    .from(timerStates)
    .where(eq(timerStates.userId, acc.userId));
  return r;
}

async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err as { code?: string; cause?: { appCode?: string } };
  }
  throw new Error("forventede en fejl");
}

describe.skipIf(!enabled)("claimForStop med endAt (web)", () => {
  it("slutter ved sidste aktivitet: tiden er slut − start", async () => {
    const acc = await seedAccount();
    const { sessionStart } = await seedRunaway(acc);
    const endAt = sessionStart.getTime() + 2 * 60_000;

    const claim = await webCaller(acc).timerSync.claimForStop({
      expectedVersion: 1,
      source: "web",
      endAt,
    });

    expect(claim.success).toBe(true);
    if (!claim.success) return;
    expect(claim.stopEnd).toEqual({
      endAt: new Date(endAt).toISOString(),
      elapsedSeconds: 120,
    });
    expect((await row(acc)).intent).toBe("stopping");
  });

  it("tiden før seneste genoptagelse (baseSeconds) tælles med", async () => {
    const acc = await seedAccount();
    const { segmentStart } = await seedRunaway(acc, {
      resumedAfterMs: HOUR,
      baseSeconds: 1800,
    });
    const endAt = segmentStart.getTime() + 10 * 60_000;

    const claim = await webCaller(acc).timerSync.claimForStop({
      expectedVersion: 1,
      source: "web",
      endAt,
    });

    expect(claim.success && claim.stopEnd?.elapsedSeconds).toBe(1800 + 600);
  });

  it("annulleret og genoptaget med samme start: session, start og klippekort-valg er uændret", async () => {
    const acc = await seedAccount();
    const { sessionStart } = await seedRunaway(acc);
    const endAt = sessionStart.getTime() + 2 * 60_000;
    await db
      .update(timerStates)
      .set({ prepaidChoice: "none" })
      .where(eq(timerStates.userId, acc.userId));
    const api = webCaller(acc).timerSync;
    const claim = await api.claimForStop({
      expectedVersion: 1,
      source: "web",
      endAt,
    });
    if (!claim.success) throw new Error("claimet skulle lykkes");
    const sessionId = claim.sessionId as string;
    const cancelled = await api.cancelStop({
      version: claim.version,
      source: "web",
      sessionId,
      stopId: claim.stopId,
    });
    expect(cancelled.success).toBe(true);

    // Som fanen skriver, når gem-dialogen lukkes (resumeAfterCancelledStop)
    const synced = await api.sync({
      isRunning: true,
      isFreshStart: true,
      startTime: sessionStart.getTime(),
      sessionStartTime: sessionStart.getTime(),
      elapsedSeconds: 86_400,
      baseSeconds: 0,
      projectId: null,
      clientId: null,
      taskId: null,
      description: "",
      source: "web",
      sessionId,
    });
    expect(synced.success).toBe(true);
    const resumed = await row(acc);
    expect(resumed).toMatchObject({
      isRunning: true,
      baseSeconds: 0,
      currentSessionId: sessionId,
      prepaidChoice: "none",
    });
    expect(resumed.startTime?.getTime()).toBe(sessionStart.getTime());

    const again = await api.claimForStop({
      expectedVersion: resumed.version ?? 0,
      source: "web",
      sessionId,
      endAt,
    });
    expect(again.success && again.stopEnd?.elapsedSeconds).toBe(120);
  });

  it.each([
    ["før start", (s: { sessionStart: Date }) => s.sessionStart.getTime() - 1],
    ["i fremtiden", () => Date.now() + 10 * 60_000],
  ])("afviser et sluttidspunkt %s og lader timeren køre", async (_n, end) => {
    const acc = await seedAccount();
    const seeded = await seedRunaway(acc);
    const before = await row(acc);

    const err = await errorOf(
      webCaller(acc).timerSync.claimForStop({
        expectedVersion: 1,
        source: "web",
        endAt: end(seeded),
      }),
    );

    expect(err.code).toBe("BAD_REQUEST");
    expect(err.cause?.appCode).toBe("STOP_END_REJECTED");
    const after = await row(acc);
    expect(after.intent).toBeNull();
    expect(after.version).toBe(before.version);
    expect(after.isRunning).toBe(true);
    expect(after.currentSessionId).toBe(before.currentSessionId);
  });

  it("afviser et sluttidspunkt før seneste genoptagelse (pausegrænsen)", async () => {
    const acc = await seedAccount();
    const { sessionStart } = await seedRunaway(acc, {
      resumedAfterMs: HOUR,
      baseSeconds: 1800,
    });

    const err = await errorOf(
      webCaller(acc).timerSync.claimForStop({
        expectedVersion: 1,
        source: "web",
        // Efter sessionens start, men inden for pausen
        endAt: sessionStart.getTime() + 40 * 60_000,
      }),
    );

    expect(err.cause?.appCode).toBe("STOP_END_REJECTED");
    expect((await row(acc)).intent).toBeNull();
  });

  it("uden endAt (ældre klienter) er svaret som før", async () => {
    const acc = await seedAccount();
    await seedRunaway(acc);

    const claim = await webCaller(acc).timerSync.claimForStop({
      expectedVersion: 1,
      source: "web",
    });

    expect(claim.success).toBe(true);
    expect("stopEnd" in claim).toBe(false);
    expect((await row(acc)).intent).toBe("stopping");
  });
});
