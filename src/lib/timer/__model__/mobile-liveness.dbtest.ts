import { eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { abandonedPredicate } from "../client-liveness";

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "beskytter en mobilstart uden loghændelse i mindst 16 timer",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerEvents, timerStates } = await import("@/lib/db/schema");
    const fx = await seedFixture();
    const mobile = sessionCaller(fx, {
      "x-timetrack-client": "mobile/1.0.0+6",
    });
    const startTime = Date.now();
    const res = await mobile.timerSync.sync({
      isRunning: true,
      startTime,
      sessionStartTime: startTime,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
    });
    expect(res.success).toBe(true);
    await db.delete(timerEvents).where(eq(timerEvents.userId, fx.userId));
    const [row] = await db
      .select()
      .from(timerStates)
      .where(eq(timerStates.userId, fx.userId));
    const abandoned = async (hours: number) => {
      const now = new Date(Number(row.lastSyncedAt) + hours * 3600000);
      const [result] = await db
        .select({
          value: sql<boolean>`${abandonedPredicate("timer_states", now)}`,
        })
        .from(timerStates)
        .where(eq(timerStates.userId, fx.userId));
      return result.value;
    };
    expect(await abandoned(3)).toBe(false);
    expect(await abandoned(16)).toBe(false);
    expect(await abandoned(17)).toBe(true);
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "giver mobilfristen, når appen overtager en webtimer ved kun at læse den",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const fx = await seedFixture();
    const web = sessionCaller(fx, { "x-timetrack-client": "web/abc123" });
    const mobile = sessionCaller(fx, {
      "x-timetrack-client": "mobile/1.0.0+6",
    });
    const startTime = Date.now();
    const res = await web.timerSync.sync({
      isRunning: true,
      startTime,
      sessionStartTime: startTime,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
    });
    expect(res.success).toBe(true);
    const read = async () => {
      const [row] = await db
        .select()
        .from(timerStates)
        .where(eq(timerStates.userId, fx.userId));
      return row;
    };
    const abandoned = async (hours: number) => {
      const now = new Date(startTime + hours * 3600000);
      const [result] = await db
        .select({
          value: sql<boolean>`${abandonedPredicate("timer_states", now)}`,
        })
        .from(timerStates)
        .where(eq(timerStates.userId, fx.userId));
      return result.value;
    };

    // En anden webfane læser: stadig brugerens egen grænse (120 min)
    await web.timerSync.getStateWithVersion();
    await vi.waitFor(async () =>
      expect((await read()).clientSeenAt).not.toBeNull(),
    );
    expect((await read()).mobileRunStart).toBeNull();
    expect(await abandoned(3)).toBe(true);

    // Appen åbnes inden for de samme 5 min og låses; webfanen er lukket
    await mobile.timerSync.getStateWithVersion();
    await vi.waitFor(async () =>
      expect((await read()).mobileRunStart?.getTime()).toBe(startTime),
    );
    expect(await abandoned(3)).toBe(false);
    expect(await abandoned(15)).toBe(false);
    expect(await abandoned(17)).toBe(true);
  },
);
