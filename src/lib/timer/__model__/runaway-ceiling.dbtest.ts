import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

/**
 * runaway_timer: en glemt timer, mens extensionen (eller en web-fane eller
 * desktop) står åben. Læsningerne er livstegn, så auto-pausen ventede for
 * evigt, og stabilitetsvagten fandt en timer over 10 t. Forløbet køres som i
 * drift: en læsning og en oprydning hvert 5. min og vagten hvert kvarter.
 */
const ENABLED = process.env.TT_DB_TESTS === "1";

async function lastServerPause(userId: string) {
  const { db } = await import("@/lib/db");
  const { timerEvents } = await import("@/lib/db/schema");
  const [e] = await db
    .select()
    .from(timerEvents)
    .where(
      and(
        eq(timerEvents.userId, userId),
        eq(timerEvents.event, "pause"),
        eq(timerEvents.source, "cron"),
      ),
    )
    .orderBy(desc(timerEvents.createdAt))
    .limit(1);
  return e;
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

it.skipIf(!ENABLED)(
  "en glemt timer med fortsatte læsninger pauses med tiden talt med, før vagten ser 10 t",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { stampClientLiveness, RUN_CEILING_MINUTES } = await import(
      "../client-liveness"
    );
    const { pauseAbandonedTimers } = await import("../server-auto-pause");
    const { queryRunningTimers } = await import("@/lib/stability/queries");
    const { detectRunawayTimers } = await import("@/lib/stability/detectors");

    const t0 = new Date("2026-12-21T07:00:00Z").getTime();
    vi.setSystemTime(new Date(t0));
    const fx = await seedFixture();
    const web = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const start = await web.timerSync.sync({
      isRunning: true,
      startTime: t0,
      sessionStartTime: t0,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
    });
    expect(start.success).toBe(true);
    const row = () =>
      db.query.timerStates.findFirst({
        where: eq(timerStates.userId, fx.userId),
      });
    expect((await row())?.autoPauseAfterMinutes ?? 0).toBeGreaterThan(0);

    let pausedAtMinute: number | null = null;
    const runawayFindings: number[] = [];
    for (let minute = 5; minute <= 11 * 60; minute += 5) {
      const now = new Date(t0 + minute * 60_000);
      vi.setSystemTime(now);
      // Extensionen står åben og læser (livstegn), brugeren er væk
      await stampClientLiveness(db, fx.userId, now);
      const paused = await pauseAbandonedTimers(db, now);
      if (paused.some((p) => p.userId === fx.userId)) pausedAtMinute = minute;
      if (minute % 15 === 0) {
        const running = (await queryRunningTimers(db, now)).filter(
          (r) => r.userId === fx.userId,
        );
        if (detectRunawayTimers(running, now).length > 0) {
          runawayFindings.push(minute);
        }
      }
      if (pausedAtMinute !== null) break;
    }

    // Pauset ved loftet (inden for én oprydning), aldrig set som løbsk
    expect(pausedAtMinute).not.toBeNull();
    // Fast loft på 9 t 30 min (570 min), uafhængigt af konstanten
    expect(RUN_CEILING_MINUTES).toBe(570);
    expect(pausedAtMinute).toBeGreaterThanOrEqual(570);
    expect(pausedAtMinute).toBeLessThan(580);
    expect(runawayFindings).toEqual([]);
    // Tiden tælles med til seneste livstegn (stemplet højst hvert 5. min)
    const afterPause = await row();
    expect(afterPause?.isRunning).toBe(false);
    expect(afterPause?.baseSeconds).toBeGreaterThanOrEqual(
      (pausedAtMinute ?? 0) * 60 - 5 * 60,
    );
    expect((await lastServerPause(fx.userId))?.detail).toMatchObject({
      reason: "server_auto_pause",
      cause: "ceiling",
    });

    // Brugeren genoptager bevidst over loftet: perioden pauses ikke igen
    const resumeAt = t0 + ((pausedAtMinute ?? 0) + 5) * 60_000;
    vi.setSystemTime(new Date(resumeAt));
    const resumed = await web.timerSync.sync({
      isRunning: true,
      startTime: resumeAt,
      sessionStartTime: t0,
      elapsedSeconds: afterPause?.baseSeconds ?? 0,
      baseSeconds: afterPause?.baseSeconds ?? 0,
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "",
      source: "web",
      isFreshStart: true,
      sessionId: (start as { sessionId: string }).sessionId,
    });
    expect(resumed.success).toBe(true);
    const later = new Date(resumeAt + 30 * 60_000);
    vi.setSystemTime(later);
    await stampClientLiveness(db, fx.userId, later);
    const again = await pauseAbandonedTimers(db, later);
    expect(again.some((p) => p.userId === fx.userId)).toBe(false);
    expect((await row())?.isRunning).toBe(true);
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);

it.skipIf(!ENABLED)(
  "en manuel pause lige under loftet fritager ikke genoptagelsen fra loftet",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { stampClientLiveness } = await import("../client-liveness");
    const { pauseAbandonedTimers } = await import("../server-auto-pause");

    const t0 = new Date("2026-12-22T07:00:00Z").getTime();
    vi.setSystemTime(new Date(t0));
    const fx = await seedFixture();
    const web = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const base = {
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "",
      source: "web" as const,
    };
    const start = await web.timerSync.sync({
      ...base,
      isRunning: true,
      startTime: t0,
      sessionStartTime: t0,
      elapsedSeconds: 0,
      baseSeconds: 0,
      isFreshStart: true,
    });
    expect(start.success).toBe(true);
    const sessionId = (start as { sessionId: string }).sessionId;
    const row = () =>
      db.query.timerStates.findFirst({
        where: eq(timerStates.userId, fx.userId),
      });

    // Brugeren pauser selv ved 9 t 25 min (33900 s) og genoptager 10 min senere
    const pauseAt = t0 + 565 * 60_000;
    vi.setSystemTime(new Date(pauseAt));
    const paused = await web.timerSync.sync({
      ...base,
      isRunning: false,
      startTime: null,
      sessionStartTime: t0,
      elapsedSeconds: 33_900,
      baseSeconds: 33_900,
      sessionId,
    });
    expect(paused.success).toBe(true);
    expect((await row())?.baseSeconds).toBe(33_900);
    const resumeAt = pauseAt + 10 * 60_000;
    vi.setSystemTime(new Date(resumeAt));
    const resumed = await web.timerSync.sync({
      ...base,
      isRunning: true,
      startTime: resumeAt,
      sessionStartTime: t0,
      elapsedSeconds: 33_900,
      baseSeconds: 33_900,
      isFreshStart: true,
      sessionId,
    });
    expect(resumed.success).toBe(true);

    // Sidste livstegn er genoptagelsen ved 9 t 25 min sessionstid (565 min);
    // oprydningen kører ved 570 min, mens klienten stadig regnes som læsende.
    // Den manuelle pause fritager ikke: loftet pauser ved seneste livstegn,
    // altså på samme basetid (33900 s) som den manuelle pause
    const ceilingAt = new Date(resumeAt + 5 * 60_000);
    vi.setSystemTime(ceilingAt);
    const p = await pauseAbandonedTimers(db, ceilingAt);
    expect(p.some((x) => x.userId === fx.userId)).toBe(true);
    const afterCeiling = await row();
    expect(afterCeiling?.isRunning).toBe(false);
    expect(afterCeiling?.baseSeconds).toBe(33_900);
    expect((await lastServerPause(fx.userId))?.detail).toMatchObject({
      cause: "ceiling",
      sessionId,
    });

    // Genoptager brugeren efter selve loftspausen, pauses perioden ikke igen
    const again = resumeAt + 10 * 60_000;
    vi.setSystemTime(new Date(again));
    const resumed2 = await web.timerSync.sync({
      ...base,
      isRunning: true,
      startTime: again,
      sessionStartTime: t0,
      elapsedSeconds: afterCeiling?.baseSeconds ?? 0,
      baseSeconds: afterCeiling?.baseSeconds ?? 0,
      isFreshStart: true,
      sessionId,
    });
    expect(resumed2.success).toBe(true);
    // Extensionen læser videre hvert 5. min i en halv time: ingen ny pause
    for (let minute = 5; minute <= 30; minute += 5) {
      const now = new Date(again + minute * 60_000);
      vi.setSystemTime(now);
      await stampClientLiveness(db, fx.userId, now);
      const none = await pauseAbandonedTimers(db, now);
      expect(none.some((x) => x.userId === fx.userId)).toBe(false);
    }
    expect((await row())?.isRunning).toBe(true);
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);

it.skipIf(!ENABLED)(
  "en pause efter tavshed lige under loftet fritager ikke genoptagelsen fra loftet",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerStates } = await import("@/lib/db/schema");
    const { stampClientLiveness } = await import("../client-liveness");
    const { pauseAbandonedTimers } = await import("../server-auto-pause");

    const t0 = new Date("2026-12-23T07:00:00Z").getTime();
    vi.setSystemTime(new Date(t0));
    const fx = await seedFixture();
    const web = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const base = {
      projectId: fx.targets.A.projectId,
      clientId: fx.targets.A.clientId,
      taskId: null,
      description: "",
      source: "web" as const,
    };
    const start = await web.timerSync.sync({
      ...base,
      isRunning: true,
      startTime: t0,
      sessionStartTime: t0,
      elapsedSeconds: 0,
      baseSeconds: 0,
      isFreshStart: true,
    });
    expect(start.success).toBe(true);
    const sessionId = (start as { sessionId: string }).sessionId;
    const row = () =>
      db.query.timerStates.findFirst({
        where: eq(timerStates.userId, fx.userId),
      });
    const at = (minute: number) => new Date(t0 + minute * 60_000);
    const heartbeat = async (minute: number) => {
      vi.setSystemTime(at(minute));
      const r = await web.timerSync.sync({
        ...base,
        isRunning: true,
        startTime: t0,
        sessionStartTime: t0,
        elapsedSeconds: minute * 60,
        baseSeconds: 0,
        sessionId,
      });
      expect(r.success).toBe(true);
    };
    const cleanup = async (minute: number) => {
      vi.setSystemTime(at(minute));
      const p = await pauseAbandonedTimers(db, at(minute));
      return p.some((x) => x.userId === fx.userId);
    };

    // Web-fanen sender heartbeats; den sidste ved 9 t 23 min, så lukkes den
    for (let minute = 5; minute <= 560; minute += 5) {
      await heartbeat(minute);
      expect(await cleanup(minute)).toBe(false);
    }
    await heartbeat(563);
    // Ingen læser ved 570 min (sidste livstegn 7 min gammelt): loftet gælder
    // ikke, men tavsheden pauser efter auto_pause_after_minutes
    let pausedAtMinute: number | null = null;
    for (let minute = 565; minute <= 900; minute += 5) {
      if (await cleanup(minute)) {
        pausedAtMinute = minute;
        break;
      }
    }
    const autoPause = (await row())?.autoPauseAfterMinutes ?? 0;
    expect(pausedAtMinute).toBeGreaterThanOrEqual(563 + autoPause);
    const afterSilence = await row();
    expect(afterSilence?.isRunning).toBe(false);
    // Tiden til sidste livstegn: 9 t 23 min, over fritagelsens grænse (33600)
    expect(afterSilence?.baseSeconds).toBe(33_780);
    expect((await lastServerPause(fx.userId))?.detail).toMatchObject({
      reason: "server_auto_pause",
      cause: "inactive",
      sessionId,
    });

    // Brugeren genoptager, og extensionen læser: loftet skal stadig pause
    const resumeMinute = (pausedAtMinute ?? 0) + 5;
    vi.setSystemTime(at(resumeMinute));
    const resumed = await web.timerSync.sync({
      ...base,
      isRunning: true,
      startTime: at(resumeMinute).getTime(),
      sessionStartTime: t0,
      elapsedSeconds: 33_780,
      baseSeconds: 33_780,
      isFreshStart: true,
      sessionId,
    });
    expect(resumed.success).toBe(true);
    let ceilingAfter: number | null = null;
    for (let minute = 5; minute <= 60; minute += 5) {
      const now = at(resumeMinute + minute);
      vi.setSystemTime(now);
      await stampClientLiveness(db, fx.userId, now);
      if (await cleanup(resumeMinute + minute)) {
        ceilingAfter = minute;
        break;
      }
    }
    // 33780 s + 7 min krydser 9 t 30 min; pausen kommer ved næste oprydning
    expect(ceilingAfter).toBe(10);
    expect((await row())?.baseSeconds ?? 0).toBeLessThan(36_000);
    expect((await lastServerPause(fx.userId))?.detail).toMatchObject({
      cause: "ceiling",
    });
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);
