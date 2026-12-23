/**
 * INTEGRATION: synkronisering af Google-begivenheder mod det fulde schema, med
 * Googles API mocket. De gemte begivenheder slås op samlet, uanset hvor mange
 * Google sender, og ændrede, aflyste, filtrerede og private begivenheder
 * behandles som før.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`); filen får sin
 * egen klon (isolatedTestDatabase).
 */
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

const h = vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "tt-g-id";
  process.env.GOOGLE_CLIENT_SECRET = ["tt", "secret"].join("-");
  class FakeOAuth2 {
    transporter = { defaults: {} };
    setCredentials() {}
  }
  return { db: undefined as unknown, listEvents: vi.fn(), FakeOAuth2 };
});

vi.mock("google-auth-library", () => ({ OAuth2Client: h.FakeOAuth2 }));
vi.mock("@googleapis/calendar", () => ({
  calendar: () => ({ events: { list: h.listEvents } }),
}));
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

import * as schema from "@/lib/db/schema";
import { syncCalendarEvents } from "@/lib/integrations/google-calendar";
import { encryptSecret } from "@/lib/utils/encryption";

const USER = "gsync-user";

function googleEvent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    etag: `etag-${id}`,
    status: "confirmed",
    summary: `Møde ${id}`,
    start: { dateTime: "2026-12-01T09:00:00Z" },
    end: { dateTime: "2026-12-01T10:00:00Z" },
    ...overrides,
  };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "synkronisering fra Google Calendar (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 2, database: testDb.name });
    const queries: string[] = [];
    const envBefore = { ...process.env };
    let connectionId: string;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
      h.db = drizzle(pg, {
        schema,
        logger: { logQuery: (query) => queries.push(query) },
      });
      process.env.ENCRYPTION_KEY = "a".repeat(64);
      await pg`
        INSERT INTO "user" ${pg({
          id: USER,
          email: "gsync@example.test",
          name: "Person",
          emailVerified: true,
        })}`;
    });

    beforeEach(async () => {
      await pg`DELETE FROM calendar_events`;
      await pg`DELETE FROM calendar_connections`;
      const [row] = await pg`
        INSERT INTO calendar_connections
          (user_id, provider, oauth_brand, access_token, refresh_token, calendar_id)
        VALUES (${USER}, 'google', 'timetrack', ${encryptSecret("ya29.a")},
                ${encryptSecret("1//r")}, 'primary')
        RETURNING id`;
      connectionId = row.id;
    });

    afterAll(async () => {
      process.env = envBefore;
      await pg.end();
      await testDb.drop();
    });

    function sync(items: unknown[]) {
      queries.length = 0;
      h.listEvents.mockResolvedValue({ data: { items, nextSyncToken: "s" } });
      return syncCalendarEvents(USER, { connectionId });
    }

    const eventReads = () =>
      queries.filter((q) => /^select .* from "calendar_events"/.test(q)).length;

    const stored = () => pg<
      {
        external_id: string;
        title: string;
        description: string | null;
        is_cancelled: boolean;
      }[]
    >`
      SELECT external_id, title, description, is_cancelled
      FROM calendar_events ORDER BY external_id`;

    it("slår 200 begivenheder op i én forespørgsel", async () => {
      const items = Array.from({ length: 200 }, (_, i) =>
        googleEvent(`e${String(i).padStart(3, "0")}`),
      );
      expect(await sync(items)).toMatchObject({ success: true, synced: 200 });
      expect(eventReads()).toBe(1);
      expect(await stored()).toHaveLength(200);

      // Uændrede begivenheder skrives ikke igen.
      expect(await sync(items)).toMatchObject({ synced: 0, updated: 0 });
      expect(eventReads()).toBe(1);
      expect(await stored()).toHaveLength(200);
    });

    it("slår ikke begivenheder op, når Google intet har ændret", async () => {
      expect(await sync([])).toMatchObject({ success: true, total: 0 });
      expect(eventReads()).toBe(0);
    });

    it("opdaterer ændrede og markerer aflyste begivenheder", async () => {
      await sync([googleEvent("a"), googleEvent("b"), googleEvent("c")]);
      const result = await sync([
        googleEvent("a", { etag: "ny", summary: "Flyttet" }),
        { id: "b", status: "cancelled" },
        { id: "ukendt", status: "cancelled" },
      ]);
      expect(result).toMatchObject({ synced: 0, updated: 1, deleted: 1 });
      expect(await stored()).toMatchObject([
        { external_id: "a", title: "Flyttet", is_cancelled: false },
        { external_id: "b", is_cancelled: true },
        { external_id: "c", title: "Møde c", is_cancelled: false },
      ]);
    });

    it("gemmer en begivenhed én gang, når den kommer på to sider", async () => {
      const result = await sync([
        googleEvent("a"),
        googleEvent("a", { etag: "ny", summary: "Seneste" }),
      ]);
      expect(result).toMatchObject({ synced: 1, updated: 1 });
      expect(await stored()).toMatchObject([
        { external_id: "a", title: "Seneste" },
      ]);
    });

    it("skjuler titel og beskrivelse og springer filtrerede over", async () => {
      await pg`
        UPDATE calendar_connections
        SET privacy_mode = 'mask_titles',
            sync_filters = '{"ignoreAllDay":true}'
        WHERE id = ${connectionId}`;
      const result = await sync([
        googleEvent("a", { description: "Fortroligt" }),
        googleEvent("b", {
          start: { date: "2026-12-01" },
          end: { date: "2026-12-02" },
        }),
      ]);
      expect(result).toMatchObject({ synced: 1, filtered: 1 });
      expect(await stored()).toMatchObject([
        { external_id: "a", title: "Optaget", description: null },
      ]);
    });
  },
);
