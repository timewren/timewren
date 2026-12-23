/**
 * INTEGRATION: vinduet for Google-synken flytter sig med tiden. Første synk
 * læser 90 dage frem, og Googles sync-token giver derefter kun ændringer, så
 * en uændret aftale længere ude skal hentes af den ugentlige fulde læsning.
 * Den rigtige synk mod det fulde schema; kun Google er erstattet, med samme
 * regler for tidsvindue, sync-token og slettede aftaler.
 *
 * Kører kun med TEST_DATABASE_URL (se src/test/test-db.ts).
 */
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

type Params = { syncToken?: string; timeMin?: string; timeMax?: string };
interface FakeEvent {
  id: string;
  start: Date;
  /** Googles "updated": hvornår aftalen sidst blev ændret eller slettet. */
  changed: Date;
  cancelled?: boolean;
}

const h = vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = ["test", "secret"].join("-");
  process.env.ENCRYPTION_KEY = "a".repeat(64);
  const google = { list: (_params: unknown): unknown => ({}) };
  class FakeOAuth2 {
    transporter = { defaults: {} };
    setCredentials() {}
    request = async ({ params }: { params: unknown }) => ({
      data: google.list(params),
    });
  }
  return { db: undefined as unknown, google, FakeOAuth2 };
});

vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const real = h.db as Record<string | symbol, unknown>;
        const value = real[prop];
        return typeof value === "function" ? value.bind(real) : value;
      },
    },
  ),
}));
vi.mock("google-auth-library", () => ({ OAuth2Client: h.FakeOAuth2 }));

import * as schema from "@/lib/db/schema";
import { encryptSecret } from "@/lib/utils/encryption";
import { syncCalendarEvents } from "../google-calendar";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const START = new Date("2026-12-01T09:00:00Z");
const day = (n: number) => new Date(START.getTime() + n * 86_400_000);

describe.skipIf(!TEST_DATABASE_URL)(
  "Google-synkens tidsvindue (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 2, database: testDb.name });
    h.db = drizzle(pg, { schema });

    let userId: string;
    let events: FakeEvent[];
    let calls: ("full" | "incremental")[];
    let failFull: boolean;

    h.google.list = (raw) => {
      const params = raw as Params;
      const nextSyncToken = new Date().toISOString();
      const item = (e: FakeEvent) => ({
        id: e.id,
        summary: e.id,
        status: e.cancelled ? "cancelled" : "confirmed",
        etag: e.changed.toISOString(),
        start: { dateTime: e.start.toISOString() },
        end: {
          dateTime: new Date(e.start.getTime() + 3_600_000).toISOString(),
        },
      });
      if (params.syncToken) {
        calls.push("incremental");
        const since = new Date(params.syncToken);
        return {
          items: events.filter((e) => e.changed > since).map(item),
          nextSyncToken,
        };
      }
      calls.push("full");
      if (failFull) throw new Error("Backend Error");
      const min = new Date(params.timeMin ?? 0);
      const max = new Date(params.timeMax ?? 0);
      return {
        items: events
          .filter((e) => !e.cancelled && e.start < max && e.start > min)
          .map(item),
        nextSyncToken,
      };
    };

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: START });
      userId = `win-${randomUUID().slice(0, 8)}`;
      calls = [];
      failFull = false;
      events = [
        { id: `${userId}-near`, start: day(40), changed: day(-5) },
        { id: `${userId}-far`, start: day(100), changed: day(-5) },
      ];
      await pg`
        INSERT INTO "user" ${pg({
          id: userId,
          email: `${userId}@example.test`,
          name: "Person",
          emailVerified: true,
        })}`;
      await pg`
        INSERT INTO calendar_connections
          (user_id, provider, provider_account_sub, access_token, refresh_token, token_expiry,
           calendar_id, sync_enabled)
        VALUES (${userId}, 'google', ${userId}, ${encryptSecret("ya29.test")},
                ${encryptSecret("1//test")}, '2099-01-01', 'primary', true)`;
      expect((await syncCalendarEvents(userId)).success).toBe(true);
      expect(calls).toEqual(["full"]);
      calls = [];
    });

    afterAll(async () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await pg.end();
      await testDb.drop();
    });

    const stored = async () => {
      const rows = await pg<{ external_id: string; is_cancelled: boolean }[]>`
        SELECT external_id, is_cancelled FROM calendar_events
        WHERE user_id = ${userId} ORDER BY start_time`;
      return rows.map(
        (r) =>
          r.external_id.replace(`${userId}-`, "") +
          (r.is_cancelled ? " (slettet)" : ""),
      );
    };

    it("en uændret aftale på dag 100 dukker op, når uret er gået 20 dage", async () => {
      expect(await stored()).toEqual(["near"]);
      vi.setSystemTime(day(20));
      expect((await syncCalendarEvents(userId)).success).toBe(true);
      expect(await stored()).toEqual(["near", "far"]);
    });

    it("læser fuldt højst én gang om ugen med synk hver 6. time", async () => {
      for (let t = 0.25; t <= 28; t += 0.25) {
        vi.setSystemTime(day(t));
        await syncCalendarEvents(userId);
      }
      expect(calls.filter((c) => c === "full")).toHaveLength(4);
      expect(await stored()).toEqual(["near", "far"]);
    });

    it("en aftale slettet siden sidste synk markeres, også når vinduet fornyes", async () => {
      events[0].cancelled = true;
      events[0].changed = day(19);
      vi.setSystemTime(day(20));
      await syncCalendarEvents(userId);
      expect(await stored()).toEqual(["near (slettet)", "far"]);
    });

    it("en fejlet fuld læsning prøves igen ved næste synk", async () => {
      vi.setSystemTime(day(20));
      failFull = true;
      expect((await syncCalendarEvents(userId)).success).toBe(false);
      failFull = false;
      vi.setSystemTime(day(20.02));
      expect((await syncCalendarEvents(userId)).success).toBe(true);
      expect(await stored()).toEqual(["near", "far"]);
    });
  },
);
