/**
 * INTEGRATION: hvilken organisation en ny session lander i (#1626).
 *
 * Kører den rigtige src/lib/auth.ts gennem route-handleren /api/auth og læser
 * resultatet, som appen gør: `subscription.getDetails` (betalingsmuren) og
 * `resolvePlanTier` (hasActiveSubscription).
 *
 * Kører kun med TEST_DATABASE_URL sat til en kasseret database med repoets
 * schema. Filen får sin egen klon (isolatedTestDatabase).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  afterAll,
  afterEach,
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
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  delete process.env.MAIL_TRANSPORT;
  return {
    db: undefined as unknown,
    codes: {} as Record<string, string>,
    queries: [] as string[],
  };
});

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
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
vi.mock("@/lib/notifications/push", () => ({ pushToUser: vi.fn() }));
vi.mock("@/lib/auth/admin-bootstrap", () => ({ bootstrapAdmin: vi.fn() }));
vi.mock("@/lib/email/welcome", () => ({ sendWelcomeEmail: vi.fn() }));
vi.mock("@/lib/email/drip", () => ({ sendDripWelcomeEmail: vi.fn() }));
vi.mock("@/lib/email/organization", () => ({
  sendOrganizationInviteEmail: vi.fn(),
}));
vi.mock("@/lib/email/security", () => ({
  sendNewLoginEmail: vi.fn(),
  sendPasswordChangedEmail: vi.fn(),
  sendTwoFactorCodeEmail: async (args: { to: string; code: string }) => {
    h.codes[args.to] = args.code;
  },
}));

import * as schema from "@/lib/db/schema";

const DAY = 86_400_000;
const TIMETRACK = "timetrack.dk";
const TIMEWREN = "timewren.com";

type Plan =
  | "none"
  | "paid"
  | "free"
  | "canceled"
  | "trial"
  | "expired"
  | "grace"
  | "unpaid";

const PLANS: Record<Exclude<Plan, "none">, object> = {
  paid: { status: "active", planTier: "team", maxSeats: 10 },
  free: { status: "free", planTier: "free", maxSeats: 3 },
  canceled: { status: "canceled", planTier: "solo" },
  trial: { status: "trialing", trialEndsAt: new Date(Date.now() + 5 * DAY) },
  expired: { status: "trialing", trialEndsAt: new Date(Date.now() - DAY) },
  grace: { status: "past_due", pastDueSince: new Date(Date.now() - 2 * DAY) },
  unpaid: { status: "past_due", pastDueSince: new Date(Date.now() - 20 * DAY) },
};

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "organisation for en ny session (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 4, database: testDb.name });
    const db = drizzle(pg, {
      schema,
      logger: { logQuery: (query) => h.queries.push(query) },
    });
    h.db = db;
    const password = randomUUID();
    let ip = 0;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
    });
    beforeEach(() => {
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      vi.stubEnv("BRANDS_CONFIG", "");
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await pg.end();
      await testDb.drop();
    });

    interface CallOptions {
      host?: string;
      cookie?: string;
      headers?: Record<string, string>;
    }

    async function call(path: string, body: unknown, opts: CallOptions = {}) {
      const { POST } = await import("@/app/api/auth/[...all]/route");
      const host = opts.host ?? TIMETRACK;
      ip += 1;
      const response = await POST(
        new Request(`https://${host}/api/auth${path}`, {
          method: "POST",
          headers: {
            host,
            origin: `https://${host}`,
            "content-type": "application/json",
            "x-forwarded-for": `10.${ip % 250}.0.1`,
            ...(opts.cookie && { cookie: opts.cookie }),
            ...opts.headers,
          },
          body: JSON.stringify(body),
        }),
      );
      return response;
    }

    /** Som en browser: den sidste værdi pr. cookienavn gælder. */
    function cookieOf(response: Response) {
      const jar = new Map<string, string>();
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        jar.set(pair.slice(0, pair.indexOf("=")), pair);
      }
      return [...jar.values()].join("; ");
    }

    async function post(path: string, body: unknown, opts?: CallOptions) {
      const response = await call(path, body, opts);
      expect(response.status, `${path}: ${await response.clone().text()}`).toBe(
        200,
      );
      return response;
    }

    /** Konto med egen organisation, som en almindelig tilmelding laver den. */
    async function signUp(host = TIMETRACK, domain = "example.test") {
      const email = `${randomUUID()}@${domain}`;
      const response = await post(
        "/sign-up/email",
        { email, password, name: "Test" },
        { host },
      );
      const user = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      if (!user) throw new Error("no user");
      const own = await db.query.members.findFirst({
        where: eq(schema.members.userId, user.id),
      });
      return {
        id: user.id,
        email,
        host,
        orgId: own?.organizationId ?? "",
        cookie: cookieOf(response),
      };
    }
    type Account = Awaited<ReturnType<typeof signUp>>;

    async function setPlan(account: Account, plan: Plan) {
      if (plan === "none") return;
      await db.insert(schema.subscriptions).values({
        userId: account.id,
        organizationId: account.orgId,
        billingCycle: "monthly",
        trialEndsAt: new Date(Date.now() - 30 * DAY),
        ...PLANS[plan],
      });
    }

    async function team(plan: Plan, host = TIMETRACK) {
      const owner = await signUp(host);
      await setPlan(owner, plan);
      return owner;
    }

    let joined = Date.now();
    async function join(account: Account, orgId: string, role = "member") {
      joined += 1000;
      await db.insert(schema.members).values({
        id: randomUUID(),
        organizationId: orgId,
        userId: account.id,
        role,
        createdAt: new Date(joined),
      });
      await db
        .update(schema.users)
        .set({ onboardingCompleted: true })
        .where(eq(schema.users.id, account.id));
    }

    async function signIn(account: Account) {
      const { email, host } = account;
      return cookieOf(
        await post("/sign-in/email", { email, password }, { host }),
      );
    }

    /** Organisation og adgang, som dashboardet ser dem for sessionen. */
    async function landing(cookie: string, host = TIMETRACK) {
      const { authForHost } = await import("@/lib/auth");
      const { appRouter } = await import("@/lib/trpc/routers");
      const { resolvePlanTier } = await import("@/lib/trpc/trpc");
      const { resolveActiveOrgId } = await import("@/lib/auth/active-org");
      const headers = new Headers({ host, cookie });
      const session = await authForHost(host).api.getSession({ headers });
      if (!session) throw new Error("no session");
      const orgId = await resolveActiveOrgId({
        db: db as never,
        userId: session.user.id,
        session,
      });
      const access = await resolvePlanTier({
        db: db as never,
        session,
        orgId,
      }).then(
        () => true,
        () => false,
      );
      const details = await appRouter
        .createCaller({ session, db, headers } as never)
        .subscription.getDetails();
      return {
        orgId,
        access,
        status: details?.status ?? null,
        stored: await storedOrg(session.session.id),
      };
    }

    async function storedOrg(sessionId: string) {
      const row = await db.query.sessions.findFirst({
        where: eq(schema.sessions.id, sessionId),
      });
      return row?.activeOrganizationId ?? null;
    }

    it("invitation accepteret, før egen organisation fik en plan: næste login lander i teamet", async () => {
      const owner = await team("paid");
      // 1. Kontoen findes, men egen organisation fik aldrig en prøveperiode.
      const member = await signUp();
      // 2. Inviteret, logget ind fra linket og medlem.
      const invited = await post(
        "/organization/invite-member",
        { email: member.email, role: "member", organizationId: owner.orgId },
        { cookie: owner.cookie },
      );
      const { id: invitationId } = (await invited.json()) as { id: string };
      const first = await signIn(member);
      await post(
        "/organization/accept-invitation",
        { invitationId },
        { cookie: first },
      );
      const inTeam = { orgId: owner.orgId, access: true, status: "active" };
      expect(await landing(first)).toMatchObject(inTeam);
      // 3. Login i en ny browser.
      expect(await landing(await signIn(member))).toMatchObject(inTeam);
    });

    it.each(["paid", "trial", "free", "canceled", "grace"] as const)(
      "ejer med adgang (%s) og et team med adgang bliver i egen organisation",
      async (plan) => {
        const owner = await team("paid");
        const account = await signUp();
        await setPlan(account, plan);
        await join(account, owner.orgId);
        expect(await landing(await signIn(account))).toMatchObject({
          orgId: account.orgId,
          access: true,
          stored: null,
        });
      },
    );

    it.each(["expired", "unpaid"] as const)(
      "ejer uden adgang (%s) lander i teamet med adgang",
      async (plan) => {
        const owner = await team("paid");
        const account = await signUp();
        await setPlan(account, plan);
        await join(account, owner.orgId);
        expect(await landing(await signIn(account))).toMatchObject({
          orgId: owner.orgId,
          access: true,
          stored: owner.orgId,
        });
      },
    );

    it("flere teams med adgang: ejer før medlem, derefter det ældste medlemskab", async () => {
      const [expired, older, newer, owned] = await Promise.all([
        team("expired"),
        team("paid"),
        team("paid"),
        team("paid"),
      ]);
      const account = await signUp();
      await join(account, expired.orgId);
      await join(account, older.orgId);
      await join(account, newer.orgId);
      expect((await landing(await signIn(account))).orgId).toBe(older.orgId);
      await join(account, owned.orgId, "owner");
      expect((await landing(await signIn(account))).orgId).toBe(owned.orgId);
    });

    it("låst medlem på Gratis har ikke adgang dér og lander i et team, der har", async () => {
      const full = await team("free");
      for (let i = 0; i < 2; i++) await join(await signUp(), full.orgId);
      const paid = await team("paid");
      const account = await signUp();
      await join(account, full.orgId);
      await join(account, paid.orgId);
      expect((await landing(await signIn(account))).orgId).toBe(paid.orgId);
    });

    it("ingen organisation med adgang: egen organisation som før", async () => {
      const owner = await team("expired");
      const account = await signUp();
      await join(account, owner.orgId);
      expect(await landing(await signIn(account))).toEqual({
        orgId: account.orgId,
        access: false,
        status: null,
        stored: null,
      });
    });

    it("kun én organisation: ingen ekstra databaseopslag", async () => {
      const account = await signUp();
      await db
        .update(schema.users)
        .set({ onboardingCompleted: true })
        .where(eq(schema.users.id, account.id));
      h.queries.length = 0;
      const cookie = await signIn(account);
      const queries = [...h.queries];
      expect(queries.filter((q) => q.includes('"subscriptions"'))).toEqual([]);
      // Kun login-opslaget af brugeren tæller medlemskaber med.
      const memberships = queries.filter((q) => q.includes('"members"'));
      expect(memberships.every((q) => q.includes('from "user"'))).toBe(true);
      expect(memberships.length).toBeLessThanOrEqual(1);
      expect(await landing(cookie)).toEqual({
        orgId: account.orgId,
        access: false,
        status: null,
        stored: null,
      });
    });

    it("fejl i opslaget: login lykkes som før, og loggen har kun id'er", async () => {
      const owner = await team("paid");
      const account = await signUp();
      await join(account, owner.orgId);
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await pg`ALTER TABLE subscriptions RENAME TO subscriptions_away`;
      let cookie: string;
      try {
        cookie = await signIn(account);
      } finally {
        await pg`ALTER TABLE subscriptions_away RENAME TO subscriptions`;
      }
      const { inspect } = await import("node:util");
      const lines = log.mock.calls.map((args) =>
        args.map((a) => inspect(a, { depth: 9 })).join(" "),
      );
      expect(lines.filter((l) => l.includes(account.id))).toHaveLength(1);
      expect(lines.join("\n")).not.toMatch(/@example\.test/);
      expect(await landing(cookie)).toMatchObject({
        orgId: account.orgId,
        stored: null,
      });
    });

    it("et senere skift af organisation og andre sessioner røres ikke", async () => {
      const owner = await team("paid");
      const account = await signUp();
      await join(account, owner.orgId);
      const first = await signIn(account);
      await post(
        "/organization/set-active",
        { organizationId: account.orgId },
        { cookie: first },
      );
      const second = await signIn(account);
      expect((await landing(second)).orgId).toBe(owner.orgId);
      expect((await landing(first)).orgId).toBe(account.orgId);
      // Sessionen fra tilmeldingen havde ingen valgt organisation.
      expect((await landing(account.cookie)).stored).toBeNull();
    });

    it("kodeskift, der lukker andre sessioner, bevarer et bevidst skift til egen organisation", async () => {
      const owner = await team("paid");
      const account = await signUp();
      await join(account, owner.orgId);
      const changePassword = async (cookie: string) =>
        cookieOf(
          await post(
            "/change-password",
            {
              currentPassword: password,
              newPassword: password,
              revokeOtherSessions: true,
            },
            { cookie },
          ),
        );
      const inTeam = await changePassword(await signIn(account));
      expect((await landing(inTeam)).orgId).toBe(owner.orgId);
      await post(
        "/organization/set-active",
        { organizationId: account.orgId },
        { cookie: inTeam },
      );
      expect((await landing(await changePassword(inTeam))).orgId).toBe(
        account.orgId,
      );
    });

    it("2FA slås til: den nye session beholder den valgte organisation", async () => {
      const [older, chosen] = await Promise.all([team("paid"), team("paid")]);
      const account = await signUp();
      await join(account, older.orgId);
      await join(account, chosen.orgId);
      const cookie = await signIn(account);
      expect((await landing(cookie)).orgId).toBe(older.orgId);
      await post(
        "/organization/set-active",
        { organizationId: chosen.orgId },
        { cookie },
      );
      const renewed = cookieOf(
        await post(
          "/two-factor/enable",
          { password, method: "otp" },
          { cookie },
        ),
      );
      expect(renewed).toContain("session_token=");
      expect((await landing(renewed)).stored).toBe(chosen.orgId);
    });

    it("brand: kun organisationer på kontoens eget brand", async () => {
      const other = await team("paid", TIMETRACK);
      const same = await team("paid", TIMEWREN);
      const account = await signUp(TIMEWREN);
      await join(account, other.orgId);
      expect(await landing(await signIn(account), TIMEWREN)).toMatchObject({
        orgId: account.orgId,
        stored: null,
      });
      await join(account, same.orgId);
      expect((await landing(await signIn(account), TIMEWREN)).orgId).toBe(
        same.orgId,
      );
    });

    it("2FA: sessionen efter koden lander i teamet", async () => {
      const owner = await team("paid");
      const account = await signUp();
      await join(account, owner.orgId);
      await post(
        "/two-factor/enable",
        { password },
        { cookie: account.cookie },
      );
      await db
        .update(schema.users)
        .set({ twoFactorEnabled: true })
        .where(eq(schema.users.id, account.id));
      const step = await post("/sign-in/email", {
        email: account.email,
        password,
      });
      expect(await step.clone().json()).toMatchObject({
        twoFactorRedirect: true,
      });
      const cookie = cookieOf(step);
      await post("/two-factor/send-otp", {}, { cookie });
      const verified = await post(
        "/two-factor/verify-otp",
        { code: h.codes[account.email] },
        { cookie },
      );
      expect((await landing(cookieOf(verified))).orgId).toBe(owner.orgId);
    });

    it.each([
      ["paid", "own"],
      ["none", "team"],
    ] as const)(
      "autojoin via domæne, egen organisation med plan %s: lander i %s",
      async (plan, expected) => {
        const domain = `${randomUUID()}.test`;
        const owner = await team("paid");
        const account = await signUp(TIMETRACK, domain);
        await setPlan(account, plan);
        await db.insert(schema.orgVerifiedDomains).values({
          organizationId: owner.orgId,
          domain,
          verificationToken: randomUUID(),
          status: "verified",
        });
        const result = await landing(await signIn(account));
        const memberships = await db.query.members.findMany({
          where: eq(schema.members.userId, account.id),
        });
        expect(memberships).toHaveLength(2);
        expect(result.orgId).toBe(
          expected === "own" ? account.orgId : owner.orgId,
        );
      },
    );

    it("impersonation vælger ingen organisation", async () => {
      const owner = await team("paid");
      const account = await signUp();
      await join(account, owner.orgId);
      const admin = await signUp();
      await db
        .update(schema.users)
        .set({ role: "admin" })
        .where(eq(schema.users.id, admin.id));
      const response = await post(
        "/admin/impersonate-user",
        { userId: account.id },
        {
          cookie: await signIn(admin),
          headers: { "x-impersonation-reason": "support" },
        },
      );
      expect(await landing(cookieOf(response))).toMatchObject({
        orgId: account.orgId,
        stored: null,
      });
    });
  },
);
