import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { detectRunawayTimers } from "@/lib/stability/detectors";
import { queryRunningTimers } from "@/lib/stability/queries";
import { connectTestDb, testPostgres } from "@/test/test-db";

vi.mock("@/lib/db", () => ({ db: {} }));

import {
  CLIENT_SEEN_STAMP_MS,
  livenessWarmedUp,
  runawayWatchReady,
  stampClientLiveness,
} from "../client-liveness";
import {
  buildLockAbandonedQuery,
  buildServerAutoPauseQuery,
  droppedSeconds,
  mapServerPausedTimer,
  pauseAbandonedTimers,
  SERVER_AUTO_PAUSE_REASON,
  serverAutoPauseEventInput,
} from "../server-auto-pause";
import { clearEmptyPausedRows } from "../sessions";

const MIN = 60_000;
const HOUR = 60 * MIN;

describe("buildServerAutoPauseQuery", () => {
  const now = new Date("2026-11-23T12:00:00.000Z");
  const dialect = new PgDialect();
  const flat = (q: { sql: string }) => q.sql.replace(/\s+/g, " ");
  const lock = dialect.sqlToQuery(buildLockAbandonedQuery(now));
  const query = dialect.sqlToQuery(buildServerAutoPauseQuery(now, ["id-1"]));
  const text = flat(query);

  it("låser kandidaterne og pauser med prædikaterne i WHERE igen (ingen read-then-write)", () => {
    expect(flat(lock)).toMatch(/^SELECT id FROM timer_states WHERE/);
    expect(flat(lock)).toContain("FOR UPDATE");
    expect(text).toMatch(/^UPDATE timer_states AS t SET/);
    expect(text).toContain("RETURNING");
    for (const [alias, t] of [
      ["timer_states", flat(lock)],
      ["t", text],
    ]) {
      expect(t).toContain(`${alias}.is_running = true`);
      expect(t).toContain(`${alias}.intent IS NULL`);
      expect(t).toContain(`COALESCE(${alias}.auto_pause_after_minutes, 0) > 0`);
      // Livstegnene står på rækken selv — ingen tokens; et læsestempel
      // tæller med stempel-intervallet oveni
      expect(t).toMatch(
        new RegExp(
          `GREATEST\\(${alias}\\.start_time, ${alias}\\.last_synced_at, ${alias}\\.client_seen_at \\+ make_interval\\(secs => \\$\\d+::int\\)\\) <`,
        ),
      );
      expect(t).not.toContain("extension_tokens");
    }
    expect(text).toContain("version = t.version + 1");
    expect(text).toMatch(/last_synced_from = \$\d+/);
    expect(query.params).toContain("server_auto_pause");
    expect(query.params).toContain("2026-11-23 12:00:00.000");
    expect(query.params).toContain("id-1");
  });

  it("pauser — nulstiller hverken session, kunde, projekt eller beskrivelse", () => {
    expect(text).toContain("is_running = false");
    expect(text).toContain("start_time = NULL");
    for (const kept of [
      "current_session_id =",
      "client_id =",
      "project_id =",
      "description =",
      "prepaid_choice =",
    ]) {
      expect(text).not.toContain(kept);
    }
  });
});

describe("livenessWarmedUp", () => {
  it("venter efter en serverstart, til læserne har nået at stemple igen", () => {
    expect(runawayWatchReady(420_000)).toBe(false);
    expect(runawayWatchReady(659_999)).toBe(false);
    expect(runawayWatchReady(660_000)).toBe(true);
    expect(livenessWarmedUp(0)).toBe(false);
    expect(livenessWarmedUp(CLIENT_SEEN_STAMP_MS)).toBe(false);
    expect(livenessWarmedUp(359_999)).toBe(false);
    expect(livenessWarmedUp(360_000)).toBe(true);
  });
});

describe("server-auto-pause-hændelsen", () => {
  const now = new Date("2026-11-23T12:00:00.000Z");
  const paused = mapServerPausedTimer({
    user_id: "u1",
    organization_id: "o1",
    start_time: "2026-11-21 04:52:00",
    base_seconds: 0,
    paused_seconds: 120,
    paused_at: "2026-11-21 04:54:00",
    project_id: null,
    client_id: "c1",
    task_id: null,
    description: "hemmelig tekst",
    version_before: 4,
    version_after: 5,
    last_synced_at: "2026-11-21 04:54:00",
    last_synced_from: "web",
    client_seen_at: null,
    auto_pause_after_minutes: 120,
    session_id: "s1",
  });

  it("læser rå SQL-tidspunkter som UTC og beregner den udeladte tid", () => {
    expect(paused.pausedAt?.toISOString()).toBe("2026-11-21T04:54:00.000Z");
    expect(droppedSeconds(paused, now)).toBe(
      (now.getTime() - Date.parse("2026-11-21T04:54:00Z")) / 1000,
    );
  });

  it("logger kun tekniske felter — aldrig beskrivelsen", () => {
    const input = serverAutoPauseEventInput(paused, now);
    expect(input).toMatchObject({
      event: "pause",
      source: "cron",
      versionBefore: 4,
      versionAfter: 5,
      baseSeconds: 120,
    });
    expect(input.detail).toMatchObject({
      reason: SERVER_AUTO_PAUSE_REASON,
      cause: "inactive",
      pausedSeconds: 120,
      trackedHours: 0,
      lastSyncedFrom: "web",
      autoPauseAfterMinutes: 120,
    });
    expect(JSON.stringify(input)).not.toContain("hemmelig");
  });
});

// Atomiciteten og prædikaterne kan kun verificeres mod en rigtig Postgres;
// uden TEST_DATABASE_URL skippes blokken (CI sætter variablen).
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DATABASE_URL)(
  "pauseAbandonedTimers (integration)",
  () => {
    const schema = `server_auto_pause_${Date.now()}`;
    const admin = testPostgres({ max: 1 });
    let pool: ReturnType<typeof postgres>;
    let db: ReturnType<typeof drizzle>;
    // Testens drizzle har intet schema (ingen `query`); oprydningen bruger kun
    // execute/insert/update.
    const pause = (now: Date) => pauseAbandonedTimers(db as never, now);

    // Faste tidspunkter: prod-fundet 21/11 kl. 04:52 UTC
    const START = new Date("2026-11-21T04:52:00.000Z");
    const at = (ms: number) => new Date(START.getTime() + ms);
    const utc = (d: Date | null) =>
      d === null ? null : d.toISOString().replace("T", " ").replace("Z", "");
    const SESSION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    beforeAll(async () => {
      await connectTestDb(admin);
      await admin.unsafe(`CREATE SCHEMA ${schema}`);
      await admin.unsafe(`
        CREATE TABLE ${schema}.timer_states (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id text NOT NULL UNIQUE,
          organization_id text,
          is_running boolean DEFAULT false,
          start_time timestamp,
          elapsed_seconds integer DEFAULT 0,
          base_seconds integer DEFAULT 0,
          project_id uuid,
          client_id uuid,
          task_id uuid,
          description text DEFAULT '',
          last_synced_at timestamp DEFAULT now(),
          last_synced_from varchar(20),
          client_seen_at timestamp,
          mobile_run_start timestamp,
          version integer NOT NULL DEFAULT 0,
          intent varchar(20),
          intent_at timestamp,
          intent_from varchar(20),
          is_idle boolean DEFAULT false,
          idle_detected_at timestamp,
          auto_pause_after_minutes integer DEFAULT 120,
          current_session_id uuid,
          prepaid_choice varchar(16),
          prepaid_package_id uuid,
          prepaid_choice_client_id uuid,
          updated_at timestamp NOT NULL DEFAULT now()
        );
        CREATE TABLE ${schema}.extension_tokens (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id text NOT NULL,
          last_used_at timestamp,
          usage_count integer DEFAULT 0,
          is_revoked boolean DEFAULT false
        );
        CREATE TABLE ${schema}.timer_sessions (
          id uuid PRIMARY KEY,
          user_id text NOT NULL,
          status varchar(12) NOT NULL,
          ended_at timestamptz,
          version integer NOT NULL DEFAULT 1,
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE ${schema}.timer_events (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id text NOT NULL,
          organization_id text,
          created_at timestamp NOT NULL DEFAULT now(),
          event varchar(32) NOT NULL,
          source varchar(16) NOT NULL,
          client_hint varchar(64),
          version_before integer,
          version_after integer,
          start_time timestamp,
          base_seconds integer,
          project_id uuid,
          client_id uuid,
          detail jsonb
        );
      `);
      pool = testPostgres({
        max: 2,
        connection: { search_path: schema },
      });
      await connectTestDb(pool);
      db = drizzle(pool);
    });

    afterAll(async () => {
      await pool?.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });

    beforeEach(async () => {
      for (const table of [
        "timer_states",
        "extension_tokens",
        "timer_sessions",
        "timer_events",
      ]) {
        await admin.unsafe(`DELETE FROM ${schema}.${table}`);
      }
    });

    // Tidspunkter sendes som tekst (`$n::text::timestamp`): den rå
    // postgres.js-klient læser ellers strengen i testens tidszone
    // (CI's TZ=Europe/Copenhagen-pass). Drizzle sender dem uændret.
    async function seed(
      userId: string,
      row: {
        start?: Date;
        lastSyncedAt: Date | null;
        autoPause?: number | null;
        baseSeconds?: number;
        intent?: string | null;
        from?: string;
        session?: string | null;
      },
    ) {
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_states
           (user_id, organization_id, is_running, start_time, base_seconds,
            elapsed_seconds, client_id, description, last_synced_at,
            last_synced_from, version, intent, auto_pause_after_minutes,
            current_session_id)
         VALUES ($1, 'o1', true, $2::text::timestamp, $3, $3, $4, 'arbejde', $5::text::timestamp, $6, 5, $7, $8,
           $9)`,
        [
          userId,
          utc(row.start ?? START),
          row.baseSeconds ?? 0,
          CLIENT,
          utc(row.lastSyncedAt),
          row.from ?? "web",
          row.intent ?? null,
          row.autoPause === undefined ? 120 : row.autoPause,
          row.session !== undefined
            ? row.session
            : userId === "closed-tab"
              ? SESSION
              : null,
        ],
      );
    }

    async function token(userId: string, lastUsedAt: Date, revoked = false) {
      const [row] = await admin.unsafe(
        `INSERT INTO ${schema}.extension_tokens (user_id, last_used_at, is_revoked)
         VALUES ($1, $2::text::timestamp, $3) RETURNING id`,
        [userId, utc(lastUsedAt), revoked],
      );
      return row.id as string;
    }

    async function event(
      userId: string,
      createdAt: Date,
      source: string,
      clientHint: string | null,
      startTime: Date | null = START,
      name = "start",
    ) {
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_events (user_id, created_at, event, source, client_hint, start_time)
         VALUES ($1, $2::text::timestamp, $5, $3, $4, $6::text::timestamp)`,
        [userId, utc(createdAt), source, clientHint, name, utc(startTime)],
      );
    }

    async function state(userId: string) {
      const [row] = await admin.unsafe(
        `SELECT * FROM ${schema}.timer_states WHERE user_id = $1`,
        [userId],
      );
      return row;
    }

    it("fanen lukket 2 min efter start (auto-pause 120): pauset ved sidste sync", async () => {
      await seed("closed-tab", { lastSyncedAt: at(2 * MIN), baseSeconds: 300 });
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_sessions (id, user_id, status) VALUES ($1, 'closed-tab', 'running')`,
        [SESSION],
      );

      // Lige før grænsen: intet sker
      expect(await pause(at(2 * MIN + 119 * MIN))).toEqual([]);
      expect((await state("closed-tab")).is_running).toBe(true);

      // 55 timer senere (prod-fundet)
      const now = at(55 * HOUR);
      const paused = await pause(now);
      expect(paused).toHaveLength(1);
      expect(paused[0]).toMatchObject({
        userId: "closed-tab",
        pausedSeconds: 300 + 120,
        versionBefore: 5,
        versionAfter: 6,
        lastSyncedFrom: "web",
        sessionId: SESSION,
      });
      expect(paused[0].pausedAt?.toISOString()).toBe(at(2 * MIN).toISOString());

      expect(await state("closed-tab")).toMatchObject({
        is_running: false,
        start_time: null,
        base_seconds: 420,
        elapsed_seconds: 420,
        version: 6,
        // Pause, ikke stop/rydning: sessionen og detaljerne bevares
        current_session_id: SESSION,
        client_id: CLIENT,
        description: "arbejde",
        // Mærket til clearEmptyPausedRows; last_synced_at er urørt
        last_synced_from: "server_auto_pause",
      });
      const [session] = await admin.unsafe(
        `SELECT status FROM ${schema}.timer_sessions WHERE id = $1`,
        [SESSION],
      );
      expect(session.status).toBe("paused");

      const events = await admin.unsafe(
        `SELECT event, source, version_before, version_after, base_seconds, detail
         FROM ${schema}.timer_events`,
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: "pause",
        source: "cron",
        version_before: 5,
        version_after: 6,
        base_seconds: 420,
      });
      expect(events[0].detail).toMatchObject({
        reason: SERVER_AUTO_PAUSE_REASON,
        cause: "inactive",
        autoPauseAfterMinutes: 120,
        lastSyncedFrom: "web",
      });

      // Anden kørsel rører intet
      expect(await pause(at(56 * HOUR))).toEqual([]);
    });

    it("en klient der synker med få minutters mellemrum i 5 timer, pauses aldrig", async () => {
      await seed("syncing", { lastSyncedAt: START });
      for (let t = 5 * MIN; t <= 5 * HOUR; t += 5 * MIN) {
        await admin.unsafe(
          `UPDATE ${schema}.timer_states SET last_synced_at = $1::text::timestamp WHERE user_id = 'syncing'`,
          [utc(at(t - 3 * MIN))],
        );
        expect(await pause(at(t))).toEqual([]);
      }
      expect(await state("syncing")).toMatchObject({
        is_running: true,
        version: 5,
      });
    });

    it("auto-pause slået fra (NULL eller 0) og et igangværende stop røres ikke", async () => {
      await seed("off-null", { lastSyncedAt: at(2 * MIN), autoPause: null });
      await seed("off-zero", { lastSyncedAt: at(2 * MIN), autoPause: 0 });
      await seed("stopping", { lastSyncedAt: at(2 * MIN), intent: "stopping" });
      expect(await pause(at(55 * HOUR))).toEqual([]);
      for (const u of ["off-null", "off-zero", "stopping"]) {
        expect((await state(u)).is_running, u).toBe(true);
      }
    });

    it("en sync der lander mellem den låsende SELECT og UPDATE, vinder", async () => {
      await seed("racer", { lastSyncedAt: at(2 * MIN) });
      // Under loftet (RUN_CEILING_MINUTES): kun livstegnene afgør pausen
      const now = at(5 * HOUR);
      const client = testPostgres({
        max: 1,
        connection: { search_path: schema },
      });
      try {
        await connectTestDb(client);
        let cron: Promise<unknown> | undefined;
        let waited = false;
        await client.begin(async (tx) => {
          // Klientens sync holder rækkelåsen …
          await tx.unsafe(
            `UPDATE timer_states SET last_synced_at = $1::text::timestamp, version = version + 1
             WHERE user_id = 'racer'`,
            [utc(now)],
          );
          // … mens cron'en starter og venter på låsen (commit efter løkken)
          cron = pause(now);
          for (let i = 0; i < 250 && !waited; i++) {
            const [w] = await admin.unsafe(
              `SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM timer_states%'`,
            );
            waited = w.n > 0;
            if (!waited) await new Promise((r) => setTimeout(r, 20));
          }
        });
        // Cron'en ventede faktisk på klientens lås — ellers tester vi intet
        expect(waited).toBe(true);
        expect(await cron).toEqual([]);
      } finally {
        await client.end();
      }
      expect(await state("racer")).toMatchObject({
        is_running: true,
        version: 6,
      });
    });

    // Klientens læsning (extension, desktop-strøm, mobil i forgrunden)
    async function seen(userId: string, seenAt: Date) {
      await admin.unsafe(
        `UPDATE ${schema}.timer_states SET client_seen_at = $2::text::timestamp WHERE user_id = $1`,
        [userId, utc(seenAt)],
      );
    }

    it("extension/desktop/mobil i forgrunden: et frisk læse-livstegn holder timeren i live, og pausen sættes ved det", async () => {
      await seed("reader-alive", {
        lastSyncedAt: at(2 * MIN),
        from: "extension",
      });
      await seen("reader-alive", at(3 * HOUR - 4 * MIN));
      await seed("reader-dead", { lastSyncedAt: at(2 * MIN), from: "desktop" });
      await seen("reader-dead", at(30 * MIN));

      const paused = await pause(at(3 * HOUR));
      expect(paused.map((p) => p.userId)).toEqual(["reader-dead"]);
      // Seneste livstegn var læsningen (30 min), ikke syncen (2 min)
      expect(paused[0].pausedSeconds).toBe(30 * 60);
      expect(paused[0].clientSeenAt?.toISOString()).toBe(
        at(30 * MIN).toISOString(),
      );
      expect((await state("reader-alive")).is_running).toBe(true);
    });

    it("andre kald med tokenet (fx fakturalisten) holder ikke timeren i live", async () => {
      // Webfanen lukket efter 2 min; en time senere henter desktop
      // fakturalisten, som stempler extension_tokens.last_used_at
      await seed("invoice-call", { lastSyncedAt: at(2 * MIN) });
      await token("invoice-call", at(62 * MIN));
      await token("invoice-call", at(2 * HOUR + 1 * MIN));
      const paused = await pause(at(2 * MIN + 121 * MIN));
      expect(paused.map((p) => p.userId)).toEqual(["invoice-call"]);
      // Pauset ved syncen — tokenbrugen tæller ikke med i tiden
      expect(paused[0].pausedSeconds).toBe(120);
    });

    it("stampClientLiveness stempler kun en kørende timer, højst hvert 5. minut, og rører hverken version eller last_synced_*", async () => {
      await seed("stamp", { lastSyncedAt: at(2 * MIN) });
      await seed("stamp-paused", { lastSyncedAt: at(2 * MIN) });
      await admin.unsafe(
        `UPDATE ${schema}.timer_states SET is_running = false WHERE user_id = 'stamp-paused'`,
      );
      const read = async (userId: string) => {
        // Som tekst: zoneløse tidspunkter må ikke læses i testens tidszone
        const [r] = await admin.unsafe(
          `SELECT to_char(client_seen_at, 'YYYY-MM-DD HH24:MI:SS.MS') AS seen,
             to_char(last_synced_at, 'YYYY-MM-DD HH24:MI:SS.MS') AS synced,
             last_synced_from, version
           FROM ${schema}.timer_states WHERE user_id = $1`,
          [userId],
        );
        return r;
      };
      await stampClientLiveness(db, "stamp", at(10 * MIN));
      expect((await read("stamp")).seen).toBe(utc(at(10 * MIN)));
      await stampClientLiveness(
        db,
        "stamp",
        at(10 * MIN + CLIENT_SEEN_STAMP_MS - MIN),
      );
      expect((await read("stamp")).seen).toBe(utc(at(10 * MIN)));
      await stampClientLiveness(
        db,
        "stamp",
        at(10 * MIN + CLIENT_SEEN_STAMP_MS + MIN),
      );
      expect(await read("stamp")).toMatchObject({
        seen: utc(at(10 * MIN + CLIENT_SEEN_STAMP_MS + MIN)),
        synced: utc(at(2 * MIN)),
        last_synced_from: "web",
        version: 5,
      });
      await stampClientLiveness(db, "stamp-paused", at(10 * MIN));
      expect((await read("stamp-paused")).seen).toBeNull();
    });

    it("en webtimer, appen har læst, får mobilfristen — også lige efter et andet læsestempel, men kun for den periode", async () => {
      await seed("takeover", { lastSyncedAt: at(2 * MIN) });
      // Extensionen har lige stemplet; appens læsning skal alligevel tælle
      await stampClientLiveness(db, "takeover", at(3 * MIN));
      await stampClientLiveness(db, "takeover", at(4 * MIN), "mobile");
      expect(await pause(at(3 * HOUR))).toEqual([]);
      expect(await pause(at(16 * HOUR))).toEqual([]);
      const paused = await pause(at(17 * HOUR));
      expect(paused.map((p) => p.userId)).toEqual(["takeover"]);
      // Pausen sættes stadig ved sidste livstegn
      expect(paused[0].pausedSeconds).toBe(4 * 60);

      // En ny webperiode arver ikke fristen
      await admin.unsafe(
        `UPDATE ${schema}.timer_states SET is_running = true,
           start_time = $1::text::timestamp, last_synced_at = $1::text::timestamp
         WHERE user_id = 'takeover'`,
        [utc(at(18 * HOUR))],
      );
      expect(await pause(at(21 * HOUR))).toHaveLength(1);
    });

    it("en læsning fra web eller extension giver ingen mobilfrist", async () => {
      await seed("reader-web", { lastSyncedAt: at(2 * MIN) });
      await stampClientLiveness(db, "reader-web", at(4 * MIN), "web");
      expect(await pause(at(3 * HOUR))).toHaveLength(1);
    });

    it("et læsestempel tæller med stempel-intervallet: en læser pauses aldrig før grænsen efter sin sidste læsning", async () => {
      // Stemplet 0:30; læseren kan have læst indtil 0:35 uden nyt stempel
      await seed("stamp-slack", { lastSyncedAt: at(2 * MIN), from: "desktop" });
      await seen("stamp-slack", at(30 * MIN));
      expect(await pause(at(30 * MIN + 121 * MIN))).toEqual([]);
      expect(await pause(at(35 * MIN + 119 * MIN))).toEqual([]);
      const paused = await pause(at(35 * MIN + 121 * MIN));
      expect(paused.map((p) => p.userId)).toEqual(["stamp-slack"]);
      // Pausen sættes ved stemplet: aldrig mere tid end klienten så
      expect(paused[0].pausedSeconds).toBe(30 * 60);
    });

    it.each(["2026-03-29T00:30:00Z", "2026-10-25T00:30:00Z"])(
      "måler 16 reelle timer over skiftet til eller fra sommertid (%s)",
      async (timestamp) => {
        const start = new Date(timestamp);
        await seed("dst", { start, lastSyncedAt: start });
        await event("dst", start, "mobile", null, start);
        const limit = start.getTime() + 16 * HOUR;
        expect(await pause(new Date(limit))).toEqual([]);
        expect(await pause(new Date(limit + 1))).toMatchObject([
          { userId: "dst", pausedSeconds: 0 },
        ]);
      },
    );

    it("respekterer en mobilgrænse over 16 timer", async () => {
      await seed("long", { lastSyncedAt: START, autoPause: 18 * 60 });
      await event("long", START, "mobile", null);
      expect(await pause(at(17 * HOUR))).toEqual([]);
      expect(await pause(at(18 * HOUR + 1))).toHaveLength(1);
    });

    it("vagten advarer kun når oprydningen burde have pauset timeren", async () => {
      const now = new Date();
      const start = new Date(now.getTime() - 12 * HOUR);
      for (const id of ["reader", "phone", "sync", "missed", "pending"]) {
        await seed(id, { start, lastSyncedAt: id === "sync" ? now : start });
      }
      await stampClientLiveness(db, "reader", now);
      await event("phone", start, "mobile", null, start);
      await admin.unsafe(
        `UPDATE ${schema}.timer_states SET last_synced_at = $1::text::timestamp WHERE user_id = 'pending'`,
        [utc(new Date(now.getTime() - 121 * MIN))],
      );
      const findings = detectRunawayTimers(
        await queryRunningTimers(db, now),
        now,
      );
      expect(findings).toHaveLength(5);
      // 12 t med en klient der stadig læser eller synker, er over loftet
      // (RUN_CEILING_MINUTES): oprydningen burde have pauset dem også. Den
      // tavse telefon og den der synkede for 121 min siden, gælder loftet ikke.
      expect(
        findings
          .filter((f) => f.severity === "warning")
          .map((f) => f.userId)
          .sort(),
      ).toEqual(["missed", "reader", "sync"]);
    });

    it("mobilappen i baggrunden (låst telefon): en kørsel startet i appen pauses først efter 16 t", async () => {
      await seed("mobile-app", { lastSyncedAt: START, session: null });
      await event(
        "mobile-app",
        START,
        "mobile",
        "mobile@1.4.0+52 mobilapp/ios",
      );
      // Appen var i forgrunden de første 10 min (læsning hvert 30. s)
      await seen("mobile-app", at(10 * MIN));
      const alive = 15 * MIN; // stempel + interval
      expect(await pause(at(alive + 3 * HOUR))).toEqual([]);
      expect(await pause(at(alive + 16 * HOUR - MIN))).toEqual([]);
      const paused = await pause(at(alive + 16 * HOUR + MIN));
      expect(paused.map((p) => p.userId)).toEqual(["mobile-app"]);
      expect(paused[0].pausedSeconds).toBe(10 * 60);
    });

    it("en genoptagelse i appen giver også mobilfristen", async () => {
      await seed("mobile-resume", { lastSyncedAt: START });
      await event(
        "mobile-resume",
        at(MIN),
        "mobile",
        "mobilapp/android",
        START,
        "resume",
      );
      expect(await pause(at(3 * HOUR))).toEqual([]);
    });

    it("mobilhændelser fra en tidligere timer eller afvisninger giver ingen mobilfrist", async () => {
      await seed("mobile-before", { lastSyncedAt: at(2 * MIN) });
      // Telefonen startede (og stoppede) en anden timer lige før denne
      await event(
        "mobile-before",
        new Date(START.getTime() - 2 * MIN),
        "mobile",
        "mobilapp/ios",
        new Date(START.getTime() - 4 * MIN),
      );
      // En afvist skrivning fra appen på denne periode tæller heller ikke
      await event(
        "mobile-before",
        at(MIN),
        "mobile",
        "mobilapp/ios",
        START,
        "client_too_old",
      );
      const paused = await pause(at(2 * MIN + 121 * MIN));
      expect(paused.map((p) => p.userId)).toEqual(["mobile-before"]);
      expect(paused[0].pausedSeconds).toBe(120);
    });

    it("et læse-livstegn der committer, mens cron'en venter på rækkelåsen, vinder", async () => {
      await seed("seen-racer", { lastSyncedAt: at(2 * MIN), from: "desktop" });
      // Under loftet (RUN_CEILING_MINUTES): kun livstegnene afgør pausen
      const now = at(5 * HOUR);
      const client = testPostgres({
        max: 1,
        connection: { search_path: schema },
      });
      try {
        await connectTestDb(client);
        let cron: Promise<unknown> | undefined;
        let waited = false;
        await client.begin(async (tx) => {
          // Desktopens ping stempler rækken og holder låsen …
          await tx.unsafe(
            `UPDATE timer_states SET client_seen_at = $1::text::timestamp
             WHERE user_id = 'seen-racer'`,
            [utc(now)],
          );
          // … mens cron'en starter og venter på låsen
          cron = pause(now);
          for (let i = 0; i < 250 && !waited; i++) {
            const [w] = await admin.unsafe(
              `SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM timer_states%'`,
            );
            waited = w.n > 0;
            if (!waited) await new Promise((r) => setTimeout(r, 20));
          }
        });
        expect(waited).toBe(true);
        expect(await cron).toEqual([]);
      } finally {
        await client.end();
      }
      expect((await state("seen-racer")).is_running).toBe(true);
    });

    it("en pause på 0 s (fanen lukket lige efter start) ryddes ikke af clearEmptyPausedRows", async () => {
      const KEPT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const LEFTOVER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      await seed("zero", { lastSyncedAt: START, session: KEPT });
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_sessions (id, user_id, status) VALUES ($1, 'zero', 'running')`,
        [KEPT],
      );
      const paused = await pause(at(3 * HOUR));
      expect(paused).toHaveLength(1);
      expect(paused[0].pausedSeconds).toBe(0);

      // Kontrol: en quickStop-rest med 0 s og uden pause-mærket ryddes stadig
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_states
           (user_id, is_running, base_seconds, elapsed_seconds, description,
            current_session_id, updated_at)
         VALUES ('leftover', false, 0, 0, '', $1, $2::text::timestamp)`,
        [LEFTOVER, utc(at(2 * HOUR))],
      );
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_sessions (id, user_id, status) VALUES ($1, 'leftover', 'paused')`,
        [LEFTOVER],
      );

      // Mærket står på rækken, ikke i hændelsesloggen: også efter de 30 dages
      // oprydning af timer_events (webhook-cleanup) er pausen beskyttet
      await admin.unsafe(`DELETE FROM ${schema}.timer_events`);

      const cleared = await clearEmptyPausedRows(
        db as never,
        at(40 * 24 * HOUR),
      );
      expect(cleared.map((r) => r.userId)).toEqual(["leftover"]);
      expect(await state("zero")).toMatchObject({
        is_running: false,
        current_session_id: KEPT,
        client_id: CLIENT,
        description: "arbejde",
        last_synced_from: "server_auto_pause",
      });

      // Skriver en klient rækken igen (fx en pause på 0 s fra web), gælder
      // den almindelige oprydning
      await admin.unsafe(
        `UPDATE ${schema}.timer_states SET last_synced_from = 'web' WHERE user_id = 'zero'`,
      );
      const later = await clearEmptyPausedRows(db as never, at(40 * 24 * HOUR));
      expect(later.map((r) => r.userId)).toEqual(["zero"]);
    });

    it("fejler hændelsen, rulles pausen tilbage (én transaktion)", async () => {
      await seed("closed-tab", { lastSyncedAt: at(2 * MIN) });
      await admin.unsafe(
        `INSERT INTO ${schema}.timer_sessions (id, user_id, status) VALUES ($1, 'closed-tab', 'running')`,
        [SESSION],
      );
      await admin.unsafe(
        `ALTER TABLE ${schema}.timer_events ADD CONSTRAINT no_cron CHECK (source <> 'cron')`,
      );
      try {
        await expect(pause(at(55 * HOUR))).rejects.toThrow();
      } finally {
        await admin.unsafe(
          `ALTER TABLE ${schema}.timer_events DROP CONSTRAINT no_cron`,
        );
      }
      expect(await state("closed-tab")).toMatchObject({
        is_running: true,
        version: 5,
      });
      const [session] = await admin.unsafe(
        `SELECT status FROM ${schema}.timer_sessions WHERE id = $1`,
        [SESSION],
      );
      expect(session.status).toBe("running");
    });
  },
);
