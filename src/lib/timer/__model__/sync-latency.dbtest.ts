import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

/**
 * Synk-latens (docs/sync.md, "Måling"): fra en timer startes på én enhed,
 * til en anden enhedstype første gang læser den. Mod rigtig Postgres og de
 * rigtige routere, med falsk ur (kun Date).
 */
const ENABLED = process.env.TT_DB_TESTS === "1";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

it.skipIf(!ENABLED)(
  "måler første læsning fra en anden enhedstype én gang pr. session, uden at kæde målingen til sessionen",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerSyncLatency, timerSyncSeen, timerStates } = await import(
      "@/lib/db/schema"
    );
    const {
      summarizeSyncLatency,
      pruneSyncObservations,
      recordSyncObservation,
      syncSeenKey,
    } = await import("../sync-latency");
    // Et skævt minut: udløbet (start + 5 min) rundes op til 08:10
    vi.setSystemTime(new Date("2026-12-21T08:01:00Z"));
    // Tabellerne er fælles for alle tests: denne test ejer dem
    await db.delete(timerSyncLatency);
    await db.delete(timerSyncSeen);
    const fx = await seedFixture();
    const mobile = sessionCaller(fx, {
      "x-timetrack-client": "mobile/1.0.0+6",
    });
    const web = sessionCaller(fx, { "x-timetrack-client": "web/model" });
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
    const sessionId = (res as { sessionId: string }).sessionId;

    const counters = () => db.select().from(timerSyncLatency);
    const total = async () =>
      (await counters()).reduce((s, r) => s + r.count, 0);
    // Routerens optagelse er fire-and-forget: vent på den konkrete tæller
    const waitForTotal = async (n: number) => {
      const deadline = performance.now() + 5_000;
      while ((await total()) !== n) {
        if (performance.now() > deadline) {
          throw new Error(`tælleren nåede ikke ${n} (er ${await total()})`);
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const sessionXmin = async () => {
      const r = (await db.execute(
        sql`SELECT xmin::text AS x FROM timer_sessions WHERE id = ${sessionId}::uuid`,
      )) as unknown as Array<{ x: string }>;
      return Array.from(r)[0]?.x;
    };

    // Samme kilde (appen selv) tæller ikke og efterlader intet
    vi.setSystemTime(new Date(startTime + 5_000));
    await recordSyncObservation(db, sessionId, "mobile", new Date());
    expect(await total()).toBe(0);
    expect(await db.select().from(timerSyncSeen)).toHaveLength(0);

    // Web ser den 12 s efter start: én måling i spanden "højst 15 s"
    const xminBefore = await sessionXmin();
    vi.setSystemTime(new Date(startTime + 12_000));
    await web.timerSync.getState();
    await waitForTotal(1);
    vi.setSystemTime(new Date(startTime + 42_000));
    await recordSyncObservation(db, sessionId, "web", new Date());
    const rows = await counters();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      startSource: "mobile",
      seenSource: "web",
      bucketMs: 15_000,
      count: 1,
      day: "2026-12-21",
    });

    // Ingen nøgle tilbage til sessionen: kun døgn, kilder, spand og antal
    expect(Object.keys(rows[0]).sort()).toEqual(
      ["bucketMs", "count", "day", "seenSource", "startSource"].sort(),
    );
    expect(Object.values(rows[0])).not.toContain(sessionId);
    // Sessionsrækken er ikke skrevet af målingen, og deduplikering og
    // tæller er committet i hver sin transaktion (forskellig xmin)
    expect(await sessionXmin()).toBe(xminBefore);

    // Deduplikeringen: kun en HMAC-nøgle og et rundet udløb
    const seen = await db.select().from(timerSyncSeen);
    expect(seen).toHaveLength(1);
    expect(Object.keys(seen[0]).sort()).toEqual(["expiresAt", "key"]);
    expect(seen[0].key).toBe(syncSeenKey(sessionId, "web"));
    expect(seen[0].key).not.toContain(sessionId);
    expect(seen[0].expiresAt.toISOString()).toBe("2026-12-21T08:10:00.000Z");
    // Hverken nøgle (usaltede hash) eller udløb (præcis start + vindue eller
    // + læsetid) kan kædes til testens session i databasen. Det afrundede
    // udløb udpeger stadig et 5-min-vindue for starten (docs/sync.md).
    const links = (await db.execute(sql`
      SELECT count(*)::int AS n FROM timer_sync_seen k JOIN timer_sessions s
        ON k.key IN (s.id::text, md5(s.id::text), md5(s.id::text || 'web'),
             encode(sha256(convert_to(s.id::text, 'UTF8')), 'hex'),
             encode(sha256(convert_to(s.id::text || 'web', 'UTF8')), 'hex'))
          OR k.expires_at = s.created_at + interval '5 minutes'
          OR k.expires_at = s.created_at + interval '12 seconds'
      WHERE s.id = ${sessionId}::uuid`)) as unknown as Array<{
      n: number;
    }>;
    expect(Array.from(links)[0].n).toBe(0);
    const xmins = (await db.execute(sql`
      SELECT (SELECT xmin::text FROM timer_sync_seen LIMIT 1) AS seen,
        (SELECT xmin::text FROM timer_sync_latency LIMIT 1) AS counter`)) as unknown as Array<{
      seen: string | null;
      counter: string | null;
    }>;
    const [x] = Array.from(xmins);
    expect(x.seen).toBeTruthy();
    expect(x.counter).toBeTruthy();
    expect(x.seen).not.toBe(x.counter);

    // Uden for vinduet (5 min): en enhed der først åbnes senere, måles ikke
    vi.setSystemTime(new Date(startTime + 6 * 60_000));
    await recordSyncObservation(db, sessionId, "desktop", new Date());
    expect(await total()).toBe(1);

    const summary = await summarizeSyncLatency(db, 7, new Date());
    expect(summary).toMatchObject({ count: 1, p50Ms: 15_000, p90Ms: 15_000 });
    expect(summary.byPath).toEqual([
      {
        startSource: "mobile",
        seenSource: "web",
        count: 1,
        p50Ms: 15_000,
        p90Ms: 15_000,
      },
    ]);

    // Deduplikeringen lever til udløbet (08:10) og ryddes præcis dér
    await pruneSyncObservations(db, new Date("2026-12-21T08:09:59Z"));
    expect(await db.select().from(timerSyncSeen)).toHaveLength(1);
    await pruneSyncObservations(db, new Date("2026-12-21T08:10:00Z"));
    expect(await db.select().from(timerSyncSeen)).toHaveLength(0);
    expect(await counters()).toHaveLength(1);

    // Tællerne efter 30 dage
    await pruneSyncObservations(db, new Date(startTime + 31 * 86_400_000));
    expect(await counters()).toHaveLength(0);
    await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
  },
);

it.skipIf(!ENABLED)(
  "deduplikerer pr. session og læsende kilde: to sessioner × to kilder giver fire målinger, en gentagen læsning ingen",
  async () => {
    const { seedFixture, sessionCaller } = await import("./world");
    const { db } = await import("@/lib/db");
    const { timerSyncLatency, timerSyncSeen, timerStates } = await import(
      "@/lib/db/schema"
    );
    const { recordSyncObservation, syncSeenKey } = await import(
      "../sync-latency"
    );
    vi.setSystemTime(new Date("2026-12-21T09:00:00Z"));
    await db.delete(timerSyncLatency);
    await db.delete(timerSyncSeen);

    // To brugere starter hver sin timer på mobilen inden for vinduet
    const fixtures = [await seedFixture(), await seedFixture()];
    const sessions: string[] = [];
    for (const fx of fixtures) {
      const startTime = Date.now();
      const res = await sessionCaller(fx, {
        "x-timetrack-client": "mobile/1.0.0+6",
      }).timerSync.sync({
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
      sessions.push((res as { sessionId: string }).sessionId);
    }
    expect(new Set(sessions).size).toBe(2);

    // Web og udvidelsen læser begge sessioner, alle inden for vinduet
    vi.setSystemTime(new Date("2026-12-21T09:00:20Z"));
    for (const s of sessions) {
      for (const src of ["web", "extension"]) {
        await recordSyncObservation(db, s, src, new Date());
      }
    }
    // En gentagen læsning (session 1 fra web) tæller ikke igen
    vi.setSystemTime(new Date("2026-12-21T09:00:40Z"));
    await recordSyncObservation(db, sessions[0], "web", new Date());

    const counters = await db.select().from(timerSyncLatency);
    expect(counters.reduce((n, r) => n + r.count, 0)).toBe(4);
    expect(
      counters.map((r) => `${r.startSource}>${r.seenSource}:${r.count}`).sort(),
    ).toEqual(["mobile>extension:2", "mobile>web:2"]);

    // Fire forskellige nøgler, én pr. (session, kilde)
    const keys = (await db.select().from(timerSyncSeen)).map((r) => r.key);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    expect(keys.sort()).toEqual(
      sessions
        .flatMap((s) => [syncSeenKey(s, "web"), syncSeenKey(s, "extension")])
        .sort(),
    );

    for (const fx of fixtures) {
      await db.delete(timerStates).where(eq(timerStates.userId, fx.userId));
    }
  },
);
