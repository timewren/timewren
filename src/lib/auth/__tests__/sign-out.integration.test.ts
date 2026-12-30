/**
 * INTEGRATION: log ud svarer kun, at det gik godt, når sessionen er væk. Kører
 * den rigtige src/lib/auth.ts og route-handleren /api/auth for begge brands
 * mod det fulde schema.
 *
 * Kører kun med TEST_DATABASE_URL sat til en kasseret database.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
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
  // Modulniveau-værdier i auth.ts læses ved import.
  process.env.NEXT_PUBLIC_APP_URL = "https://timetrack.dk";
  process.env.NEXT_PUBLIC_BRAND = "timetrack";
  process.env.REQUIRE_EMAIL_VERIFICATION = "false";
  process.env.AUTH_COOKIE_DOMAIN = ".timetrack.dk";
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  delete process.env.MAIL_TRANSPORT;
  return { db: undefined as unknown };
});
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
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
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/auth/admin-bootstrap", () => ({ bootstrapAdmin: vi.fn() }));
vi.mock("@/lib/email/welcome", () => ({ sendWelcomeEmail: vi.fn() }));
vi.mock("@/lib/email/drip", () => ({ sendDripWelcomeEmail: vi.fn() }));
vi.mock("@/lib/email/security", () => ({
  sendNewLoginEmail: vi.fn(),
  sendPasswordChangedEmail: vi.fn(),
  sendTwoFactorCodeEmail: vi.fn(),
}));

import * as schema from "@/lib/db/schema";

const TIMETRACK = "timetrack.dk";
const TIMEWREN = "timewren.com";

describe.skipIf(!process.env.TEST_DATABASE_URL)("log ud (integration)", () => {
  const testDb = isolatedTestDatabase();
  const pg = testPostgres({ max: 4, database: testDb.name });
  const db = drizzle(pg, { schema });
  h.db = db;
  const password = randomUUID();
  let ip = 0;

  beforeAll(async () => {
    await testDb.create();
    await connectTestDb(pg);
    await db.execute(sql`
      CREATE FUNCTION test_reject() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'rejected by the test';
      END $$ LANGUAGE plpgsql`);
    // NULL fra en BEFORE-trigger: rækken bliver stående uden en fejl.
    await db.execute(sql`
      CREATE FUNCTION test_skip() RETURNS trigger AS $$
      BEGIN
        RETURN NULL;
      END $$ LANGUAGE plpgsql`);
  });
  beforeEach(() => {
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
    vi.stubEnv("BRANDS_CONFIG", "");
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await pg.end();
    await testDb.drop();
  });

  /** Browserens cookies: navn → værdi. */
  type Jar = Map<string, string>;
  const cookieHeader = (jar: Jar) =>
    [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  async function call(
    host: string,
    path: string,
    body: unknown,
    jar: Jar = new Map(),
    headers: Record<string, string> = {},
  ) {
    const { POST } = await import("@/app/api/auth/[...all]/route");
    ip += 1;
    return POST(
      new Request(`https://${host}/api/auth${path}`, {
        method: "POST",
        headers: {
          host,
          origin: `https://${host}`,
          "content-type": "application/json",
          "x-forwarded-for": `10.${ip % 250}.0.1`,
          cookie: cookieHeader(jar),
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
  }
  const signOut = (host: string, jar: Jar) => call(host, "/sign-out", {}, jar);

  /** Som en browser: den sidste værdi pr. cookienavn gælder. */
  function store(jar: Jar, response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return jar;
  }

  async function signUp(host: string) {
    const email = `${randomUUID()}@example.test`;
    const response = await call(host, "/sign-up/email", {
      email,
      password,
      name: "Test",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const { user } = (await response.json()) as { user: { id: string } };
    return { id: user.id, jar: store(new Map(), response) };
  }

  const sessionsOf = (userId: string) =>
    db.$count(schema.sessions, eq(schema.sessions.userId, userId));

  /** Sessionen, som sider, server-handlinger og API'er slår den op. */
  async function sessionFor(host: string, jar: Jar) {
    const { authForHost } = await import("@/lib/auth");
    const headers = new Headers({ host, cookie: cookieHeader(jar) });
    return authForHost(host).api.getSession({ headers });
  }

  /** Mens `run` kører, afviser databasen ændringen på tabellen. */
  async function rejecting(
    change: "DELETE ON session" | "INSERT ON admin_activity_logs",
    run: () => Promise<unknown>,
    trigger = "test_reject",
  ) {
    const table = change.split(" ON ")[1];
    await pg.unsafe(
      `CREATE TRIGGER ${trigger} BEFORE ${change} FOR EACH ROW EXECUTE FUNCTION ${trigger}()`,
    );
    try {
      await run();
    } finally {
      await pg.unsafe(`DROP TRIGGER ${trigger} ON ${table}`);
    }
  }

  async function expectStillSignedIn(response: Response) {
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "SESSION_NOT_ENDED" });
    expect(response.headers.getSetCookie()).toEqual([]);
  }

  function expectSignedOut(response: Response) {
    expect(response.status).toBe(200);
    expect(
      response.headers
        .getSetCookie()
        .some((c) => c.includes("session_token=;") && /max-age=0/i.test(c)),
    ).toBe(true);
  }

  describe.each([TIMETRACK, TIMEWREN])("%s", (host) => {
    it("afvist sletning: svaret er en fejl, og næste forsøg lykkes", async () => {
      const { id, jar } = await signUp(host);
      await rejecting("DELETE ON session", async () => {
        await expectStillSignedIn(await signOut(host, jar));
      });
      expect((await sessionFor(host, jar))?.user.id).toBe(id);

      expectSignedOut(await signOut(host, jar));
      expect(await sessionsOf(id)).toBe(0);
    });

    it("sprunget over uden en fejl: svaret er en fejl og én linje i loggen", async () => {
      const { id, jar } = await signUp(host);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await rejecting(
          "DELETE ON session",
          async () => expectStillSignedIn(await signOut(host, jar)),
          "test_skip",
        );
        const lines = logged.mock.calls
          .map(String)
          .filter((line) => line.startsWith("[Auth] Log ud fejlede"));
        expect(lines).toHaveLength(1);
      } finally {
        logged.mockRestore();
      }
      expect(await sessionsOf(id)).toBe(1);
      expectSignedOut(await signOut(host, jar));
    });

    it("sessionerne kan ikke læses: svaret er en fejl", async () => {
      const { id, jar } = await signUp(host);
      await pg`ALTER TABLE session RENAME TO session_away`;
      try {
        await expectStillSignedIn(await signOut(host, jar));
      } finally {
        await pg`ALTER TABLE session_away RENAME TO session`;
      }
      expect(await sessionsOf(id)).toBe(1);
      expectSignedOut(await signOut(host, jar));
      expect(await sessionsOf(id)).toBe(0);
    });

    it("sessionen er væk, eller cookien er ødelagt eller mangler: lykkes", async () => {
      const { id, jar } = await signUp(host);
      const broken = new Map(
        [...jar].map(([name, value]) => [name, `x${value}`] as const),
      );
      expectSignedOut(await signOut(host, broken));
      expectSignedOut(await signOut(host, new Map()));
      expect(await sessionsOf(id)).toBe(1);

      await db.delete(schema.sessions).where(eq(schema.sessions.userId, id));
      expectSignedOut(await signOut(host, jar));
    });

    it("to faner samtidig og en tredje bagefter: alle lykkes", async () => {
      const { id, jar } = await signUp(host);
      const both = await Promise.all([signOut(host, jar), signOut(host, jar)]);
      for (const response of both) expectSignedOut(response);
      expectSignedOut(await signOut(host, jar));
      expect(await sessionsOf(id)).toBe(0);
    });

    it("cookien fra før log ud giver ingen session bagefter", async () => {
      const { id, jar } = await signUp(host);
      expect((await sessionFor(host, jar))?.user.id).toBe(id);
      expectSignedOut(await signOut(host, jar));

      expect(await sessionFor(host, jar)).toBeNull();
      const update = await call(host, "/update-user", { name: "Ny" }, jar);
      expect(update.status).toBe(401);
      expect(await sessionsOf(id)).toBe(0);
    });
  });

  describe("log ind som", () => {
    async function impersonate() {
      const admin = await signUp(TIMETRACK);
      const user = await signUp(TIMETRACK);
      await db
        .update(schema.users)
        .set({ role: "admin" })
        .where(eq(schema.users.id, admin.id));
      await db
        .delete(schema.sessions)
        .where(eq(schema.sessions.userId, user.id));
      const response = await call(
        TIMETRACK,
        "/admin/impersonate-user",
        { userId: user.id },
        admin.jar,
        { "x-impersonation-reason": "Test" },
      );
      expect(response.status, await response.clone().text()).toBe(200);
      return { userId: user.id, jar: store(admin.jar, response) };
    }

    const endsOf = (userId: string) =>
      db
        .select({ details: schema.adminActivityLogs.details })
        .from(schema.adminActivityLogs)
        .where(
          and(
            eq(schema.adminActivityLogs.targetUserId, userId),
            eq(schema.adminActivityLogs.action, "impersonation_stopped"),
          ),
        );

    it("log ud giver én linje i loggen, også fra to faner", async () => {
      const { userId, jar } = await impersonate();
      const both = await Promise.all([
        signOut(TIMETRACK, jar),
        signOut(TIMETRACK, jar),
      ]);
      for (const response of both) expectSignedOut(response);
      expect(await sessionsOf(userId)).toBe(0);
      expect(await endsOf(userId)).toEqual([
        { details: expect.objectContaining({ via: "/sign-out" }) },
      ]);
    });

    it("loggen kan ikke skrives: sessionen består, og svaret er en fejl", async () => {
      const { userId, jar } = await impersonate();
      await rejecting("INSERT ON admin_activity_logs", async () => {
        await expectStillSignedIn(await signOut(TIMETRACK, jar));
      });
      expect(await sessionsOf(userId)).toBe(1);
      expect(await endsOf(userId)).toEqual([]);

      expectSignedOut(await signOut(TIMETRACK, jar));
      expect(await sessionsOf(userId)).toBe(0);
      expect(await endsOf(userId)).toHaveLength(1);
    });
  });
});
