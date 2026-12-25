/**
 * INTEGRATION: signup på tværs af brands MED mailbekræftelse (som i Cloud).
 * host-auth.integration.test.ts kører uden mailkrav; her er flaget ikke sat,
 * så auth.ts kræver bekræftelse, og bekræftelsesmails fanges af en mock.
 *
 * - en bekræftet konto på det andet brand giver det generiske signup-svar
 *   (samme form som en ny adresse) og ændres ikke;
 * - en ubekræftet, ubrugt konto på det andet brand afløses, og den nye konto
 *   skal bekræftes, før den kan logge ind.
 *
 * Kører kun med TEST_DATABASE_URL sat til en kasseret database med repoets
 * schema (`drizzle-kit push`, som CI's Unit Tests-job). Filen får sin egen
 * klon af den (isolatedTestDatabase), som slettes bagefter.
 */
import { randomBytes, randomUUID } from "node:crypto";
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
  process.env.NEXT_PUBLIC_APP_URL = "https://timetrack.dk";
  process.env.NEXT_PUBLIC_BRAND = "timetrack";
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  delete process.env.MAIL_TRANSPORT;
  return {
    db: undefined as unknown,
    failure: null as Error | null,
    mails: [] as string[],
    verifyLinks: {} as Record<string, string>,
  };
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
vi.mock("@/lib/trpc/trpc", async () => {
  const { initTRPC } = await import("@trpc/server");
  const t = initTRPC.create();
  return {
    router: t.router,
    adminProcedure: t.procedure,
    supporterProcedure: t.procedure,
  };
});
vi.mock("@/lib/trpc/routers/admin/shared", () => ({ logAdminAction: vi.fn() }));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_opts: unknown, fn: () => unknown) => fn()),
  captureException: vi.fn(),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));
vi.mock("@/lib/auth/admin-bootstrap", () => ({ bootstrapAdmin: vi.fn() }));
const mail = (name: string) => async (args: { to?: string }) => {
  if (h.failure) throw h.failure;
  h.mails.push(`${name}:${args?.to}`);
};
vi.mock("@/lib/email/welcome", () => ({ sendWelcomeEmail: mail("welcome") }));
vi.mock("@/lib/email/drip", () => ({
  sendDripWelcomeEmail: mail("drip_welcome"),
}));
vi.mock("@/lib/email/security", () => ({
  sendNewLoginEmail: mail("new_login"),
  sendPasswordChangedEmail: mail("password_changed"),
  sendTwoFactorCodeEmail: mail("two_factor"),
}));
vi.mock("@/lib/email/password-reset", () => ({
  sendPasswordResetEmail: mail("password_reset"),
}));
vi.mock("@/lib/email/magic-link", () => ({
  sendMagicLinkEmail: mail("magic_link"),
}));
vi.mock("@/lib/email/verification", () => ({
  sendVerificationEmail: async (args: {
    to: string;
    verificationUrl: string;
  }) => {
    h.verifyLinks[args.to] = args.verificationUrl;
    await mail("verification")(args);
  },
}));

import * as schema from "@/lib/db/schema";
import { deliveryError } from "@/lib/email/delivery-rejection";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DATABASE_URL)(
  "signup på tværs af brands med mailkrav (integration)",
  () => {
    const run = randomUUID().slice(0, 8);
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 2, database: testDb.name });
    h.db = drizzle(pg, { schema });
    const password = `pw-${randomBytes(9).toString("hex")}`;
    let ip = 0;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
    });

    beforeEach(() => {
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      vi.stubEnv("BRANDS_CONFIG", "");
      h.failure = null;
      h.mails = [];
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await pg.end();
      await testDb.drop();
    });

    const newEmail = (name: string) => {
      return `hostverify-${run}-${name}@example.test`;
    };

    const headers = (host: string) => ({
      host,
      origin: `https://${host}`,
      "content-type": "application/json",
      // Independent clients need independent signup subnets (signup-guard).
      "x-forwarded-for": `10.1.${++ip % 250}.1`,
    });

    async function call(host: string, path: string, body: unknown) {
      const { POST } = await import("@/app/api/auth/[...all]/route");
      return POST(
        new Request(`https://${host}/api/auth${path}`, {
          method: "POST",
          headers: headers(host),
          body: JSON.stringify(body),
        }),
      );
    }

    const signUp = (host: string, email: string) =>
      call(host, "/sign-up/email", { email, password, name: "Test" });
    const signIn = (host: string, email: string) =>
      call(host, "/sign-in/email", { email, password });

    async function verify(host: string, email: string) {
      const link = h.verifyLinks[email];
      expect(link).toBeDefined();
      const url = new URL(link);
      const { GET } = await import("@/app/api/auth/[...all]/route");
      return GET(
        new Request(`https://${host}${url.pathname}${url.search}`, {
          headers: headers(host),
        }),
      );
    }

    async function userRow(email: string) {
      const [u] = await pg<{ id: string; brand: string; verified: boolean }[]>`
      SELECT id, brand, "emailVerified" AS verified FROM "user" WHERE email = ${email}`;
      return u;
    }

    function expectThreeDayLink(link: string) {
      const token = new URL(link).searchParams.get("token") ?? "";
      const { iat, exp } = JSON.parse(
        Buffer.from(token.split(".")[1], "base64url").toString(),
      );
      expect(exp - iat).toBe(72 * 3600);
    }

    it.each([
      ["timetrack.dk", "drip_welcome"],
      ["timewren.com", "welcome"],
    ])("welcomes only after verification on %s", async (host, type) => {
      const email = newEmail(host);
      expect((await signUp(host, email)).status).toBe(200);
      expect(h.mails).toEqual([`verification:${email}`]);
      expectThreeDayLink(h.verifyLinks[email]);
      await verify(host, email);
      expect((await userRow(email)).verified).toBe(true);
      await verify(host, email);
      expect(h.mails.filter((m) => m === `${type}:${email}`)).toHaveLength(1);
    });

    it("welcomes a verified OAuth signup immediately and only once", async () => {
      const { auth } = await import("@/lib/auth");
      const { internalAdapter } = await auth.$context;
      const email = newEmail("oauth");
      const { user } = await internalAdapter.createOAuthUser(
        { email, name: "Test", emailVerified: true },
        { providerId: "google", accountId: randomUUID() },
      );
      expect(h.mails).toEqual([`drip_welcome:${email}`]);
      await internalAdapter.updateUser(user.id, { emailVerified: false });
      await internalAdapter.updateUser(user.id, { emailVerified: true });
      expect(h.mails).toEqual([`drip_welcome:${email}`]);
    });

    it.each(["timetrack.dk", "timewren.com"])(
      "keeps signupReminders private on %s",
      async (host) => {
        const email = newEmail(`private-${host}`);
        const response = await call(host, "/sign-up/email", {
          email,
          password,
          name: "Test",
          signupReminders: 2,
        });
        expect(response.status).toBe(200);
        const { user } = await response.json();
        expect(user.email).toBe(email);
        expect(user).not.toHaveProperty("signupReminders");
        const [row] =
          await pg`SELECT signup_reminders FROM "user" WHERE email = ${email}`;
        expect(row.signup_reminders).toBe(0);
      },
    );

    it("welcomes a manually verified signup once", async () => {
      const { adminUsersRouter } = await import(
        "@/lib/trpc/routers/admin/users"
      );
      const caller = adminUsersRouter.createCaller({
        db: h.db,
        session: { user: { id: "admin" } },
        headers: new Headers(),
      } as Parameters<typeof adminUsersRouter.createCaller>[0]);
      const email = newEmail("manual");
      await signUp("timetrack.dk", email);
      const { id: userId } = await userRow(email);
      const input = { userId, reason: "Test" };
      await caller.manuallyVerifyEmail(input);
      expect(h.mails).toEqual([
        `verification:${email}`,
        `drip_welcome:${email}`,
      ]);
      await caller.manuallyVerifyEmail(input);
      expect(h.mails).toHaveLength(2);
    });

    it.each([429, null])(
      "only releases rejected sends (status %s)",
      async (status) => {
        const { remindUnverified } = await import(
          "@/lib/email/verification-reminder"
        );
        const { auth } = await import("@/lib/auth");
        const email = newEmail(`retry-${status}`);
        await signUp("timetrack.dk", email);
        const { id } = await userRow(email);
        const user = {
          id,
          email,
          name: "Test",
          brand: "timetrack",
          signupReminders: 0,
          createdAt: new Date(Date.now() - 86400000),
        };
        h.failure = deliveryError("Send failed", status);
        const failure = h.failure;
        await expect(remindUnverified(user, new Date())).rejects.toBe(failure);
        h.failure = null;
        expect(await remindUnverified(user, new Date())).toBe(status === 429);
        const { internalAdapter } = await auth.$context;
        h.failure = failure;
        await internalAdapter.updateUser(id, { emailVerified: true });
        h.failure = null;
        await internalAdapter.updateUser(id, { emailVerified: true });
        await internalAdapter.updateUser(id, { emailVerified: true });
        expect(
          h.mails.filter((m) => m === `drip_welcome:${email}`),
        ).toHaveLength(status === 429 ? 1 : 0);
      },
    );

    it("sends fresh, usable reminder links once per stage and stops on verification", async () => {
      const { remindUnverified } = await import(
        "@/lib/email/verification-reminder"
      );
      const host = "timewren.com";
      const email = newEmail("remind");
      await signUp(host, email);
      const { id } = await userRow(email);
      const user = {
        id,
        email,
        brand: "timewren",
        name: "Test",
        createdAt: new Date(),
        signupReminders: 0,
      };
      const at = (hours: number) =>
        new Date(user.createdAt.getTime() + hours * 3600000);
      const initial = h.verifyLinks[email];
      const results = await Promise.all([
        remindUnverified(user, at(1)),
        remindUnverified(user, at(1)),
      ]);
      expect(results.sort()).toEqual([false, true]);
      const first = h.verifyLinks[email];
      expect(first).not.toBe(initial);
      expectThreeDayLink(first);
      expect(new URL(first).host).toBe(host);
      await verify(host, email);
      expect((await userRow(email)).verified).toBe(true);
      const controlEmail = newEmail("control");
      await signUp(host, controlEmail);
      const control = {
        ...user,
        email: controlEmail,
        id: (await userRow(controlEmail)).id,
      };
      expect(await remindUnverified(control, at(1))).toBe(true);
      const controlFirst = h.verifyLinks[controlEmail];
      expect(
        await remindUnverified({ ...user, signupReminders: 1 }, at(24)),
      ).toBe(false);
      expect(
        await remindUnverified({ ...control, signupReminders: 1 }, at(24)),
      ).toBe(true);
      expect(h.verifyLinks[controlEmail]).not.toBe(controlFirst);
      expectThreeDayLink(h.verifyLinks[controlEmail]);
      await verify(host, controlEmail);
      expect((await userRow(controlEmail)).verified).toBe(true);
      expect(h.mails.filter((m) => m === `verification:${email}`)).toHaveLength(
        2,
      );
    });

    it.each(["bounced", "complained", "event", "orphan"])(
      "suppresses reminders after %s",
      async (status) => {
        const { remindUnverified } = await import(
          "@/lib/email/verification-reminder"
        );
        const email = newEmail(status);
        await signUp("timetrack.dk", email);
        const { id } = await userRow(email);
        const other = newEmail(`other-${status}`);
        await signUp("timetrack.dk", other);
        const otherUser = await userRow(other);
        const message = randomUUID();
        if (status === "orphan") {
          await pg`INSERT INTO email_events(resend_email_id,event_type,metadata) VALUES (${message},'bounced',${JSON.stringify({ to: [other, email.toUpperCase()] })}::jsonb)`;
        } else
          await pg`INSERT INTO sent_emails(user_id, recipient_email, email_type, resend_email_id, latest_status)
        VALUES (${otherUser.id},${email.toUpperCase()},'email_verification',${message},${status === "event" ? "sent" : status})`;
        if (status === "event")
          await pg`INSERT INTO email_events(resend_email_id,event_type) VALUES (${message},'bounced')`;
        h.mails = [];
        expect(
          await remindUnverified(
            {
              id,
              email,
              name: "Test",
              brand: "timetrack",
              signupReminders: 0,
              createdAt: new Date(Date.now() - 86400000),
            },
            new Date(),
          ),
        ).toBe(false);
        expect(h.mails).toEqual([]);
      },
    );

    const cookieNames = (res: Response) =>
      res.headers.getSetCookie().map((c) => c.split("=")[0]);
    /** Alle tilmeldinger husker browseren, men ingen får en session. */
    const signupCookies = ["better-auth.signup_browser"];
    /** Shape af et signup-svar uden id'er og tidsstempler. */
    const shape = async (res: Response) => ({
      status: res.status,
      cookies: cookieNames(res),
      body: Object.keys((await res.json()) as object).sort(),
    });

    it("bekræftet konto på det andet brand: generisk svar, kontoen uændret", async () => {
      const email = newEmail("verified-tw");
      expect((await signUp("timewren.com", email)).status).toBe(200);
      expect((await verify("timewren.com", email)).status).toBeLessThan(400);
      const before = await userRow(email);
      expect(before).toMatchObject({ brand: "timewren", verified: true });

      h.mails = [];
      const dup = await shape(await signUp("timetrack.dk", email));
      const fresh = await shape(
        await signUp("timetrack.dk", newEmail("fresh-tt")),
      );
      expect(dup).toEqual(fresh);
      expect(dup.status).toBe(200);
      expect(dup.cookies).toEqual(signupCookies);
      expect(await userRow(email)).toEqual(before);
      expect(h.mails).not.toContain(`verification:${email}`);
    });

    it("ubekræftet konto på det andet brand afløses, og den nye skal bekræftes", async () => {
      const email = newEmail("squat-tw");
      expect((await signUp("timewren.com", email)).status).toBe(200);
      const squatter = await userRow(email);
      expect(squatter).toMatchObject({ brand: "timewren", verified: false });
      delete h.verifyLinks[email];

      h.mails = [];
      const res = await signUp("timetrack.dk", email);
      expect(res.status).toBe(200);
      expect(cookieNames(res)).toEqual(signupCookies);
      const replaced = await userRow(email);
      expect(replaced.id).not.toBe(squatter.id);
      expect(replaced).toMatchObject({ brand: "timetrack", verified: false });
      expect(h.mails).toContain(`verification:${email}`);

      // Ingen login før bekræftelse.
      const early = await signIn("timetrack.dk", email);
      expect(early.status).toBe(403);
      expect(((await early.json()) as { code?: string }).code).toBe(
        "EMAIL_NOT_VERIFIED",
      );

      expect((await verify("timetrack.dk", email)).status).toBeLessThan(400);
      expect((await userRow(email)).verified).toBe(true);
      expect((await signIn("timetrack.dk", email)).status).toBe(200);
    });
  },
);
