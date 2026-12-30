/**
 * INTEGRATION: tilmelding til en adresse med en afventende invitation, MED
 * mailbekræftelse (som i Cloud). Kører den rigtige src/lib/auth.ts mod det
 * fulde schema; mails fanges af en mock.
 *
 * Kører kun med TEST_DATABASE_URL sat til en kasseret database.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { after } from "next/server";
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
  process.env.NEXT_PUBLIC_APP_URL = "https://timetrack.dk";
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  delete process.env.MAIL_TRANSPORT;
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = crypto.randomUUID();
  process.env.GITHUB_CLIENT_ID = "test-client";
  process.env.GITHUB_CLIENT_SECRET = crypto.randomUUID();
  process.env.MICROSOFT_CLIENT_ID = "test-client";
  process.env.MICROSOFT_CLIENT_SECRET = crypto.randomUUID();
  process.env.ALUNTA_PLAN_TEAM_SEATS = "team-seats";
  process.env.ALUNTA_PLAN_TEAM_MONTHLY = "team-base";
  process.env.ENCRYPTION_KEY =
    `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "");
  return {
    db: undefined as unknown,
    verifyLinks: {} as Record<string, string>,
    magicLinks: {} as Record<string, string>,
    passwordLinks: {} as Record<string, { url: string; invited?: boolean }>,
    passwordMails: 0,
    mailFails: false,
    /** Kører, før appen åbner en transaktion. */
    onTransaction: undefined as (() => Promise<void> | void) | undefined,
    /** Kører, når pladserne er talt, og før en invitation oprettes. */
    onSeatsCounted: undefined as (() => Promise<void>) | undefined,
    /** Pladsabonnementet i Alunta og ændringerne af det. */
    quantity: 0,
    quantities: [] as number[],
    /** Planen hos Alunta, og om fornyelsen af pladserne er stoppet. */
    planUuid: "",
    seatsEnd: null as string | null,
    seatCalls: [] as string[],
    seatCancelledAt: null as string | null,
    onCancel: undefined as (() => Promise<void>) | undefined,
  };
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
        if (prop === "transaction" && typeof value === "function") {
          return async (...args: unknown[]) => {
            await h.onTransaction?.();
            return value.apply(real, args);
          };
        }
        return typeof value === "function" ? value.bind(real) : value;
      },
    },
  ),
}));
vi.mock("@/lib/org-seats", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/org-seats")>();
  return {
    ...real,
    countOrgMembers: async (orgId: string) => {
      const count = await real.countOrgMembers(orgId);
      await h.onSeatsCounted?.();
      return count;
    },
  };
});
vi.mock("@/lib/alunta", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/alunta")>();
  const end = () => new Date(Date.now() + 10 * 86_400_000).toISOString();
  const plan = () => ({
    uuid: h.planUuid,
    status: "active",
    plan: { uuid: "team-base", name: "Team" },
  });
  const seats = () => ({
    uuid: "seats",
    status: h.seatsEnd ? "under_cancellation" : "active",
    end_date: h.seatsEnd,
    plan: { uuid: "team-seats", name: "Pladser" },
    quantity: h.quantity,
  });
  return {
    ...real,
    alunta: {
      subscriptions: {
        listAllForCustomer: async () => [plan(), seats()],
        get: async (uuid: string) => ({
          data: uuid === "seats" ? seats() : plan(),
        }),
        // Aluntas API kræver mindst 1.
        updateQuantity: async (_uuid: string, quantity: number) => {
          if (quantity < 1) throw new real.AluntaApiError(422, "Alunta 422");
          h.quantity = quantity;
          h.quantities.push(quantity);
        },
        cancelPreview: async () => ({ data: { end_date: end() } }),
        cancel: async () => {
          await h.onCancel?.();
          h.seatCalls.push("cancel");
          h.seatsEnd = end();
          h.seatCancelledAt = new Date().toISOString();
          return { data: seats() };
        },
        resume: async () => {
          h.seatCalls.push("resume");
          h.seatsEnd = null;
          return { data: seats() };
        },
      },
      events: {
        cancellations: async (uuid: string) => ({
          data: [
            {
              type: "membership_cancelled",
              created_at: h.seatCancelledAt,
              membership: { uuid },
            },
          ],
        }),
      },
    },
  };
});
vi.mock("@/lib/email/organization", () => ({
  sendOrganizationInviteEmail: vi.fn(),
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/auth/admin-bootstrap", () => ({ bootstrapAdmin: vi.fn() }));
vi.mock("@/lib/email/signup-welcome", () => ({ sendPendingWelcome: vi.fn() }));
vi.mock("@/lib/email/security", () => ({
  sendNewLoginEmail: vi.fn(),
  sendPasswordChangedEmail: vi.fn(),
  sendTwoFactorCodeEmail: vi.fn(),
}));
vi.mock("@/lib/email/password-reset", () => ({
  sendPasswordResetEmail: async (args: {
    to: string;
    resetUrl: string;
    invited?: boolean;
  }) => {
    if (h.mailFails) throw new Error("mail");
    h.passwordMails++;
    h.passwordLinks[args.to] = { url: args.resetUrl, invited: args.invited };
  },
}));
vi.mock("@/lib/email/magic-link", () => ({
  sendMagicLinkEmail: async (args: { to: string; magicLinkUrl: string }) => {
    h.magicLinks[args.to] = args.magicLinkUrl;
  },
}));
vi.mock("@/lib/email/verification", () => ({
  sendVerificationEmail: async (args: {
    to: string;
    verificationUrl: string;
  }) => {
    h.verifyLinks[args.to] = args.verificationUrl;
  },
}));

import * as schema from "@/lib/db/schema";

const ORIGIN = "https://timetrack.dk";
const HOUR = 3_600_000;

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "tilmelding med en afventende invitation (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 6, database: testDb.name });
    const db = drizzle(pg, { schema });
    h.db = db;
    const password = randomUUID();
    let ip = 0;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
    });
    beforeEach(() => {
      h.verifyLinks = {};
      h.passwordLinks = {};
      h.passwordMails = 0;
      h.mailFails = false;
      h.onTransaction = undefined;
      h.onSeatsCounted = undefined;
      h.quantity = 0;
      h.quantities = [];
      h.onCancel = undefined;
      h.seatCalls = [];
      h.seatsEnd = null;
    });
    afterAll(async () => {
      await pg.end();
      await testDb.drop();
    });

    async function request(path: string, body?: unknown, cookie = "") {
      const { auth } = await import("@/lib/auth");
      return auth.handler(
        new Request(new URL(path, `${ORIGIN}/api/auth/`), {
          method: body === undefined ? "GET" : "POST",
          headers: {
            origin: ORIGIN,
            cookie,
            "content-type": "application/json",
            "x-forwarded-for": `10.${Math.floor(++ip / 250)}.${ip % 250}.1`,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
    }

    /** En organisation med `seats` pladser og en invitation til en ny adresse. */
    async function invite({ seats = 5, expiresIn = HOUR } = {}) {
      const ownerId = randomUUID();
      const orgId = randomUUID();
      const invitationId = randomUUID();
      const email = `${randomUUID()}@example.test`;
      await db.insert(schema.users).values({
        id: ownerId,
        email: `${ownerId}@example.test`,
        name: "Ejer",
        emailVerified: true,
      });
      await db
        .insert(schema.organizations)
        .values({ id: orgId, name: "Firma", slug: orgId });
      await db.insert(schema.members).values({
        id: randomUUID(),
        organizationId: orgId,
        userId: ownerId,
        role: "owner",
      });
      await db.insert(schema.subscriptions).values({
        userId: ownerId,
        organizationId: orgId,
        planTier: "team",
        billingCycle: "monthly",
        status: "active",
        maxSeats: seats,
        trialEndsAt: new Date(),
      });
      await db.insert(schema.invitations).values({
        id: invitationId,
        organizationId: orgId,
        email,
        role: "admin",
        status: "pending",
        expiresAt: new Date(Date.now() + expiresIn),
        inviterId: ownerId,
      });
      return { orgId, invitationId, email };
    }

    /** Endnu en invitation fra samme organisation. */
    async function inviteAgain(
      orgId: string,
      email: string,
      { role = "member", expiresIn = HOUR } = {},
    ) {
      const owner = await db.query.members.findFirst({
        where: and(
          eq(schema.members.organizationId, orgId),
          eq(schema.members.role, "owner"),
        ),
      });
      const id = randomUUID();
      await db.insert(schema.invitations).values({
        id,
        organizationId: orgId,
        email,
        role,
        status: "pending",
        expiresAt: new Date(Date.now() + expiresIn),
        inviterId: owner?.userId ?? "",
      });
      return id;
    }
    const expire = (invitationId: string) =>
      db
        .update(schema.invitations)
        .set({ expiresAt: new Date(Date.now() - HOUR) })
        .where(eq(schema.invitations.id, invitationId));
    const setSeats = (orgId: string, maxSeats: number) =>
      db
        .update(schema.subscriptions)
        .set({ maxSeats })
        .where(eq(schema.subscriptions.organizationId, orgId));
    const inviteStatus = async (id: string) =>
      (
        await db.query.invitations.findFirst({
          where: eq(schema.invitations.id, id),
        })
      )?.status;
    /** Optagne pladser: medlemmer og gyldige invitationer. */
    const seatsUsed = async (orgId: string) => {
      const { countSeatUsage } = await import("@/lib/billing/seat-usage");
      return (await countSeatUsage(db, orgId)).total;
    };
    const markers = async (email: string) =>
      db.query.verifications.findMany({
        where: eq(
          schema.verifications.identifier,
          `invited-signup:${await userId(email)}`,
        ),
      });
    /** Nulstil koden fra linket i mailen. */
    async function resetByMail(email: string) {
      await request("request-password-reset", { email, redirectTo: "/login" });
      const url = new URL(h.passwordLinks[email].url);
      const newPassword = randomUUID();
      const res = await request("reset-password", {
        newPassword,
        token: url.pathname.split("/").at(-1),
      });
      expect(res.status).toBe(200);
      delete h.passwordLinks[email];
      return newPassword;
    }

    /** Hele login-forløbet hos en udbyder, kun dens egne svar er erstattet. */
    async function socialSignIn(
      email: string,
      {
        provider: providerId = "github",
        emailVerified = false,
        id = randomUUID(),
        callbackURL = "/dashboard",
        claims,
      }: {
        provider?: string;
        emailVerified?: boolean;
        id?: string;
        callbackURL?: string;
        claims?: Record<string, string>;
      } = {},
    ) {
      const { auth } = await import("@/lib/auth");
      const ctx = await auth.$context;
      const provider = ctx.socialProviders.find((p) => p.id === providerId);
      if (!provider) throw new Error(`${providerId} er ikke registreret`);
      const encode = (part: unknown) =>
        Buffer.from(JSON.stringify(part)).toString("base64url");
      vi.spyOn(provider, "validateAuthorizationCode").mockResolvedValue({
        accessToken: randomUUID(),
        idToken: claims && `${encode({})}.${encode(claims)}.`,
      });
      vi.spyOn(provider, "getUserInfo").mockResolvedValue({
        user: { id, email, name: "Ny Kollega", emailVerified },
        data: { id, sub: id, oid: id },
      } as never);
      const start = await request("sign-in/social", {
        provider: providerId,
        callbackURL,
      });
      const { url } = (await start.json()) as { url: string };
      const stateParam = new URL(url).searchParams.get("state");
      const done = await request(
        `callback/${providerId}?code=test&state=${stateParam}`,
        undefined,
        cookies(start),
      );
      expect(done.headers.get("set-cookie")).toContain("session_token");
      return cookies(done);
    }

    const only = (cookie: string, name: string) =>
      cookie
        .split("; ")
        .filter((c) => c.includes(name))
        .join("; ");

    /** Passkey, 2FA, telefon, API-nøgle og apps på en konto. */
    async function connect(email: string) {
      const id = await userId(email);
      const phoneNumber = `+45${randomUUID()}`;
      await db
        .update(schema.users)
        .set({
          phoneNumber,
          phoneNumberVerified: true,
          twoFactorEnabled: true,
        })
        .where(eq(schema.users.id, id));
      await db.insert(schema.passkeys).values({
        id: randomUUID(),
        userId: id,
        publicKey: randomUUID(),
        credentialID: randomUUID(),
      });
      await db.insert(schema.twoFactors).values({
        id: randomUUID(),
        userId: id,
        secret: randomUUID(),
        backupCodes: "[]",
      });
      await db.insert(schema.apiKeys).values({
        userId: id,
        name: "Integration",
        keyHash: randomUUID(),
        keyPrefix: "tk_live_test",
      });
      await db
        .insert(schema.extensionTokens)
        .values({ userId: id, name: "Udvidelse", tokenHash: randomUUID() });
      await db
        .insert(schema.desktopDevices)
        .values({ userId: id, machineId: randomUUID() });
      return phoneNumber;
    }

    /** Alt, der giver adgang til kontoen. */
    async function access(email: string) {
      const user = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      const id = user?.id ?? "";
      const accounts = await db.query.accounts.findMany({
        where: eq(schema.accounts.userId, id),
      });
      const sessions = await db.query.sessions.findMany({
        where: eq(schema.sessions.userId, id),
      });
      const passkeys = await db.query.passkeys.findMany({
        where: eq(schema.passkeys.userId, id),
      });
      const twoFactors = await db.query.twoFactors.findMany({
        where: eq(schema.twoFactors.userId, id),
      });
      const keys = await db.query.apiKeys.findMany({
        where: eq(schema.apiKeys.userId, id),
      });
      const tokens = await db.query.extensionTokens.findMany({
        where: eq(schema.extensionTokens.userId, id),
      });
      const devices = await db.query.desktopDevices.findMany({
        where: eq(schema.desktopDevices.userId, id),
      });
      return {
        accounts: accounts.map((a) => a.providerId).sort(),
        passwords: accounts.map((a) => a.password).filter(Boolean),
        sessions: sessions.map((s) => s.id).sort(),
        passkeys: passkeys.length,
        twoFactors: twoFactors.length,
        twoFactorEnabled: user?.twoFactorEnabled,
        phoneNumber: user?.phoneNumber ?? null,
        apiKeys: keys.filter((k) => !k.isRevoked).length,
        extension: tokens.filter((t) => !t.isRevoked).length,
        desktop: devices.length,
      };
    }
    const nothingConnected = {
      passkeys: 0,
      twoFactors: 0,
      twoFactorEnabled: false,
      phoneNumber: null,
      apiKeys: 0,
      extension: 0,
      desktop: 0,
    };

    async function signUp(email: string, callbackURL = "/dashboard") {
      const res = await request("sign-up/email", {
        email,
        password,
        name: "Ny Kollega",
        callbackURL,
      });
      expect(res.status).toBe(200);
      return cookies(res);
    }
    const cookies = (res: Response) =>
      res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
    const acceptPath = (id: string) => `/auth/accept-invitation?token=${id}`;
    const signIn = async (email: string, code = password) =>
      (await request("sign-in/email", { email, password: code })).status;
    /** `cookie` fra tilmeldingen: linket åbnes i samme browser. */
    const verify = (email: string, cookie = "") => {
      expect(h.verifyLinks[email]).toBeDefined();
      return request(h.verifyLinks[email], undefined, cookie);
    };
    async function userId(email: string) {
      const user = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      return user?.id ?? "";
    }
    /** Den gamle kode er væk, og linket i mailen giver en ny. */
    async function expectNewPassword(email: string) {
      expect(await signIn(email)).toBe(401);
      const mail = h.passwordLinks[email];
      expect(mail?.invited).toBe(true);
      const link = new URL(mail.url);
      expect(link.origin + link.pathname).toBe(`${ORIGIN}/auth/reset-password`);
      const newPassword = randomUUID();
      const reset = await request("reset-password", {
        newPassword,
        token: link.searchParams.get("token"),
      });
      expect(reset.status).toBe(200);
      expect(await signIn(email, newPassword)).toBe(200);
      expect(await signIn(email)).toBe(401);
    }

    async function state(email: string, orgId: string, invitationId: string) {
      const user = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      const memberships = await db.query.members.findMany({
        where: eq(schema.members.userId, user?.id ?? ""),
      });
      const invitation = await db.query.invitations.findFirst({
        where: eq(schema.invitations.id, invitationId),
      });
      return {
        role: memberships.find((m) => m.organizationId === orgId)?.role ?? null,
        otherOrgs: memberships.filter((m) => m.organizationId !== orgId).length,
        invitation: invitation?.status,
        onboarded: user?.onboardingCompleted,
      };
    }
    const cancel = (invitationId: string) =>
      db
        .update(schema.invitations)
        .set({ status: "canceled" })
        .where(eq(schema.invitations.id, invitationId));
    const waiting = {
      role: null,
      otherOrgs: 0,
      invitation: "pending",
      onboarded: false,
    };
    const joined = {
      role: "admin",
      otherOrgs: 0,
      invitation: "accepted",
      onboarded: true,
    };

    it("tilmeldt og ikke bekræftet: invitationen står åben", async () => {
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      expect(await state(email, orgId, invitationId)).toEqual(waiting);
      expect(await signIn(email)).toBe(403);
    });

    it.each([
      ["fra invitationens link", true],
      ["uden om linket", false],
    ])(
      "tilmelding %s, bekræftet i samme browser: medlem, og koden gælder",
      async (_name, fromLink) => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(
          email,
          fromLink ? acceptPath(invitationId) : undefined,
        );
        expect(await state(email, orgId, invitationId)).toEqual(waiting);

        const res = await verify(email, cookie);
        expect(res.headers.get("set-cookie")).toContain("session_token");
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(h.passwordLinks[email]).toBeUndefined();
        expect(await signIn(email)).toBe(200);
      },
    );

    it("bekræftet i en anden browser: medlem, men med en ny kode", async () => {
      const { orgId, invitationId, email } = await invite();
      await signUp(email, acceptPath(invitationId));

      const res = await verify(email);
      expect(res.headers.get("set-cookie")).toContain("session_token");
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      await expectNewPassword(email);
    });

    it("tilmeldt to gange, bekræftet i den anden browser: ny kode", async () => {
      const { invitationId, email } = await invite();
      await signUp(email, acceptPath(invitationId));
      const cookie = await signUp(email, acceptPath(invitationId));
      expect(cookie).not.toBe("");
      await verify(email, cookie);
      expect(await signIn(email)).toBe(401);
    });

    it("svaret på tilmeldingen er ens med og uden en invitation", async () => {
      const { email } = await invite();
      const names = (cookie: string) =>
        cookie.split("; ").map((c) => c.split("=")[0]);
      const invited = await signUp(email);
      const other = await signUp(`${randomUUID()}@example.test`);
      expect(names(invited)).toEqual(names(other));
    });

    it("bekræftet med et link, der er bestilt igen: ny kode", async () => {
      const { invitationId, email } = await invite();
      await signUp(email);
      await request("send-verification-email", {
        email,
        callbackURL: acceptPath(invitationId),
      });
      await verify(email);
      expect(await signIn(email)).toBe(401);
    });

    it("invitationen må udløbe mellem tilmelding og bekræftelse", async () => {
      const { orgId, invitationId, email } = await invite();
      await signUp(email, acceptPath(invitationId));
      await db
        .update(schema.invitations)
        .set({ expiresAt: new Date(Date.now() - HOUR) })
        .where(eq(schema.invitations.id, invitationId));
      await verify(email);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
    });

    it("trukket tilbage før bekræftelsen: eget arbejdsområde i stedet", async () => {
      const { orgId, invitationId, email } = await invite();
      const cookie = await signUp(email, acceptPath(invitationId));
      await cancel(invitationId);
      await verify(email, cookie);
      expect(await state(email, orgId, invitationId)).toEqual({
        role: null,
        otherOrgs: 1,
        invitation: "canceled",
        onboarded: false,
      });
      expect(await signIn(email)).toBe(200);
    });

    it("trukket tilbage, bekræftet i en anden browser: eget arbejdsområde og en ny kode", async () => {
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      await cancel(invitationId);
      await verify(email);
      expect((await state(email, orgId, invitationId)).otherOrgs).toBe(1);
      await expectNewPassword(email);
    });

    it("fejler mailen om en ny kode, får brugeren alligevel et arbejdsområde", async () => {
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      await cancel(invitationId);
      h.mailFails = true;
      const res = await verify(email);
      expect(res.headers.get("set-cookie")).toContain("session_token");
      expect((await state(email, orgId, invitationId)).otherOrgs).toBe(1);
    });

    it("en fuld organisation: ingen ekstra plads, og næste login prøver igen", async () => {
      const { orgId, invitationId, email } = await invite({ seats: 1 });
      const cookie = await signUp(email, acceptPath(invitationId));
      await verify(email, cookie);
      expect(await state(email, orgId, invitationId)).toEqual(waiting);

      await db
        .update(schema.subscriptions)
        .set({ maxSeats: 2 })
        .where(eq(schema.subscriptions.organizationId, orgId));
      expect(await signIn(email)).toBe(200);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      // Koden blev vurderet ved bekræftelsen og røres ikke igen.
      expect(h.passwordLinks[email]).toBeUndefined();
      expect(await signIn(email)).toBe(200);
    });

    it("fuld organisation og en anden browser: den nye kode overlever næste login", async () => {
      const { orgId, invitationId, email } = await invite({ seats: 1 });
      await signUp(email);
      await verify(email);
      await expectNewPassword(email);
      expect(await state(email, orgId, invitationId)).toEqual(waiting);
    });

    it("fejler indløsningen, prøver næste login igen", async () => {
      const { orgId, invitationId, email } = await invite();
      const cookie = await signUp(email, acceptPath(invitationId));
      await pg.unsafe(`
        CREATE FUNCTION fail_member() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'test'; END $$;
        CREATE TRIGGER fail_member BEFORE INSERT ON members
          FOR EACH ROW EXECUTE FUNCTION fail_member();`);
      try {
        await verify(email, cookie);
      } finally {
        await pg.unsafe("DROP FUNCTION fail_member CASCADE");
      }
      expect(await state(email, orgId, invitationId)).toEqual(waiting);
      expect(await signIn(email)).toBe(200);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
    });

    it("overhales bekræftelsen, der fjernede koden, sendes mailen alligevel", async () => {
      const { joinAfterVerification } = await import("@/lib/auth");
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      const [user] = await db
        .update(schema.users)
        .set({ emailVerified: true })
        .where(eq(schema.users.email, email))
        .returning();
      // Den første har fjernet koden og holdes, til den anden er helt færdig.
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let transactions = 0;
      h.onTransaction = () => {
        if (++transactions < 2) return;
        h.onTransaction = undefined;
        reached.resolve();
        return release.promise;
      };
      const slow = joinAfterVerification(user);
      await reached.promise;
      await joinAfterVerification(user);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      expect(h.passwordMails).toBe(0);
      release.resolve();
      await slow;

      expect(h.passwordMails).toBe(1);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      await expectNewPassword(email);
    });

    it("to samtidige bekræftelser tager ventemarkeringen på skift", async () => {
      const { completeInvitedSignup } = await import(
        "@/lib/auth/invited-signup"
      );
      const { db: appDb } = await import("@/lib/db");
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      const id = await userId(email);
      // Begge er forbi den første transaktion, før nogen meldes ind.
      const both = Promise.withResolvers<void>();
      let transactions = 0;
      h.onTransaction = () => {
        transactions++;
        if (transactions === 4) both.resolve();
        return transactions > 2 ? both.promise : undefined;
      };
      const results = await Promise.all([
        completeInvitedSignup(appDb, id),
        completeInvitedSignup(appDb, id),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(["joined", "none"]);
      expect(results.filter((r) => r.newPasswordToken)).toHaveLength(1);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      const logs = await db.query.orgAuditLogs.findMany({
        where: eq(schema.orgAuditLogs.organizationId, orgId),
      });
      expect(logs).toHaveLength(1);
    });

    it("to samtidige bekræftelser og én ledig plads: ét nyt medlem", async () => {
      const { joinAfterVerification } = await import("@/lib/auth");
      const first = await invite({ seats: 2 });
      const second = await invite();
      await db
        .update(schema.invitations)
        .set({ organizationId: first.orgId })
        .where(eq(schema.invitations.id, second.invitationId));
      await signUp(first.email);
      await signUp(second.email);
      const users = await Promise.all(
        [first.email, second.email].map(async (email) => ({
          id: await userId(email),
          emailVerified: true,
        })),
      );
      await Promise.all(users.map((user) => joinAfterVerification(user)));
      const rows = await db.query.members.findMany({
        where: eq(schema.members.organizationId, first.orgId),
      });
      expect(rows).toHaveLength(2);
    });

    it("invitationen trækkes tilbage undervejs: svaret er gone", async () => {
      const { joinInvitedOrg } = await import("@/lib/auth/invited-signup");
      const { orgId, invitationId, email } = await invite();
      const id = randomUUID();
      await db.insert(schema.users).values({ id, email, name: "Ny" });
      // Læst som åben, men trukket tilbage før indløsningen.
      await cancel(invitationId);
      const result = await joinInvitedOrg(
        db,
        { id, email },
        { id: invitationId, organizationId: orgId, role: "admin" },
      );
      expect(result).toBe("gone");
      expect(await state(email, orgId, invitationId)).toEqual({
        ...waiting,
        invitation: "canceled",
      });
    });

    it("magic link på en ventende konto: medlem uden den første kode", async () => {
      const { orgId, invitationId, email } = await invite();
      const cookie = await signUp(email, acceptPath(invitationId));
      await request("sign-in/magic-link", { email, callbackURL: "/dashboard" });
      const task = vi.mocked(after).mock.lastCall?.[0];
      if (typeof task === "function") await task();
      const res = await request(h.magicLinks[email], undefined, cookie);
      expect(res.headers.get("set-cookie")).toContain("session_token");
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      expect(await signIn(email)).toBe(401);
      expect(h.passwordLinks[email]).toBeUndefined();
      const open = await db.query.sessions.findMany({
        where: eq(schema.sessions.userId, await userId(email)),
      });
      expect(open).toHaveLength(1);
    });

    describe("uden mailbekræftelse (selvhost)", () => {
      beforeEach(() => vi.stubEnv("REQUIRE_EMAIL_VERIFICATION", "false"));
      afterEach(() => vi.unstubAllEnvs());

      it("fra invitationens link: medlem med det samme", async () => {
        const { orgId, invitationId, email } = await invite();
        await signUp(email, acceptPath(invitationId));
        expect(await state(email, orgId, invitationId)).toEqual(joined);
      });

      it("uden om linket: eget arbejdsområde, og invitationen står åben", async () => {
        const { orgId, invitationId, email } = await invite();
        await signUp(email);
        expect(await state(email, orgId, invitationId)).toEqual({
          ...waiting,
          otherOrgs: 1,
        });
      });

      it("listen over egne invitationer svarer 403", async () => {
        const { invitationId, email } = await invite();
        await signUp(email);
        const cookie = cookies(
          await request("sign-in/email", { email, password }),
        );
        const path = "organization/list-user-invitations";
        const res = await request(path, undefined, cookie);
        expect(res.status).toBe(403);
        expect(await res.text()).not.toContain(invitationId);

        vi.stubEnv("REQUIRE_EMAIL_VERIFICATION", "true");
        const cloud = await request(path, undefined, cookie);
        expect(cloud.status).toBe(200);
        expect(await cloud.text()).toContain(invitationId);
      });
    });

    it("en administrators bekræftelse gør brugeren til medlem og beholder koden", async () => {
      const { joinAfterVerification } = await import("@/lib/auth");
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      const [user] = await db
        .update(schema.users)
        .set({ emailVerified: true })
        .where(eq(schema.users.email, email))
        .returning();
      await joinAfterVerification(user, { keepPassword: true });
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      expect(await signIn(email)).toBe(200);
    });

    it("bekræftelsen bruges én gang, også når medlemmet fjernes bagefter", async () => {
      const { auth } = await import("@/lib/auth");
      const { orgId, invitationId, email } = await invite();
      await signUp(email, acceptPath(invitationId));
      await verify(email);
      const id = await userId(email);
      await db
        .delete(schema.members)
        .where(
          and(
            eq(schema.members.userId, id),
            eq(schema.members.organizationId, orgId),
          ),
        );
      const { internalAdapter } = await auth.$context;
      await internalAdapter.updateUser(id, { name: "Nyt navn" });
      expect((await state(email, orgId, invitationId)).role).toBeNull();
    });

    describe("den nyeste invitation gælder", () => {
      it("sendt igen efter udløb: medlem på den nye", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        await cancel(invitationId);
        const again = await inviteAgain(orgId, email, { role: "admin" });
        await verify(email, cookie);
        expect(await state(email, orgId, again)).toEqual(joined);
        expect(await inviteStatus(invitationId)).toBe("canceled");
      });

      it("inviteret igen med en anden rolle: den nye rolle, og kun én invitation bruges", async () => {
        const { orgId, invitationId, email } = await invite();
        const other = await invite();
        const elsewhere = await inviteAgain(other.orgId, email);
        const colleague = await inviteAgain(
          orgId,
          `${randomUUID()}@example.test`,
        );
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        const again = await inviteAgain(orgId, email.toUpperCase());
        await verify(email, cookie);
        expect(await state(email, orgId, again)).toEqual({
          ...joined,
          role: "member",
        });
        expect(await inviteStatus(invitationId)).toBe("canceled");
        expect(await inviteStatus(elsewhere)).toBe("pending");
        expect(await inviteStatus(colleague)).toBe("pending");
      });

      it("er den nyeste trukket tilbage, bruges en ældre ikke", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        await cancel(await inviteAgain(orgId, email));
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toMatchObject({
          role: null,
          otherOrgs: 1,
        });
      });

      it("et medlem beholder sin rolle", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(email, acceptPath(invitationId));
        await db.insert(schema.members).values({
          id: randomUUID(),
          organizationId: orgId,
          userId: await userId(email),
          role: "member",
        });
        await verify(email, cookie);
        expect((await state(email, orgId, invitationId)).role).toBe("member");
      });

      it("en kode, der er vurderet, røres ikke, når en ny invitation bruges", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 1 });
        const cookie = await signUp(email, acceptPath(invitationId));
        await verify(email, cookie);
        await cancel(invitationId);
        const again = await inviteAgain(orgId, email);
        await setSeats(orgId, 2);
        expect(await signIn(email)).toBe(200);
        expect((await state(email, orgId, again)).role).toBe("member");
        expect(await signIn(email)).toBe(200);
      });
    });

    describe("bekræftet efter invitationens udløb", () => {
      it("pladsen er væk: eget arbejdsområde med det samme", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        await setSeats(orgId, 1);
        await verify(email, cookie);
        const own = { ...waiting, otherOrgs: 1 };
        expect(await state(email, orgId, invitationId)).toEqual(own);
        expect(await markers(email)).toHaveLength(0);
        expect(await seatsUsed(orgId)).toBe(1);
        // Næste login ændrer intet, heller ikke når der kommer en plads.
        await setSeats(orgId, 2);
        expect(await signIn(email)).toBe(200);
        expect(await state(email, orgId, invitationId)).toEqual(own);
      });

      it("pladsen er givet til en anden invitation: den beholder den", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        await inviteAgain(orgId, `${randomUUID()}@example.test`);
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toMatchObject({
          role: null,
          otherOrgs: 1,
        });
        expect(await seatsUsed(orgId)).toBe(2);
      });

      it("pladsen er der: medlem inden for loftet", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(await seatsUsed(orgId)).toBe(2);
      });
    });

    describe("pladser, når invitationen er udløbet", () => {
      afterEach(() => vi.unstubAllEnvs());
      const own = { ...waiting, otherOrgs: 1 };
      /** Organisationens pladser betales efter forbrug i Alunta. */
      const paySeats = (orgId: string) => {
        h.planUuid = randomUUID();
        return db
          .update(schema.subscriptions)
          .set({ aluntaSubscriptionId: h.planUuid })
          .where(eq(schema.subscriptions.organizationId, orgId));
      };
      const maxSeats = async (orgId: string) =>
        (
          await db.query.subscriptions.findFirst({
            where: eq(schema.subscriptions.organizationId, orgId),
          })
        )?.maxSeats;
      async function sync(orgId: string) {
        const { syncSeatsToUsage } = await import("@/lib/billing/auto-seats");
        const result = await syncSeatsToUsage(orgId, { reason: "test" });
        expect(result.ok).toBe(true);
      }
      function pause() {
        const reached = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        return {
          reached: reached.promise,
          release: release.resolve,
          hold: () => {
            reached.resolve();
            return release.promise;
          },
        };
      }
      async function ownerCookie(orgId: string) {
        const { auth } = await import("@/lib/auth");
        const owner = await db.query.members.findFirst({
          where: and(
            eq(schema.members.organizationId, orgId),
            eq(schema.members.role, "owner"),
          ),
          with: { user: true },
        });
        const { password: hasher } = await auth.$context;
        await db.insert(schema.accounts).values({
          id: randomUUID(),
          userId: owner?.userId ?? "",
          providerId: "credential",
          accountId: owner?.userId ?? "",
          password: await hasher.hash(password),
        });
        return cookies(
          await request("sign-in/email", {
            email: owner?.user.email,
            password,
          }),
        );
      }

      it("bekræftet under afstemningen: antallet af betalte pladser stiger ikke", async () => {
        vi.stubEnv("AUTOMATIC_SEAT_STOPS", "true");
        const { orgId, invitationId, email } = await invite({ seats: 3 });
        await paySeats(orgId);
        const colleague = randomUUID();
        await db.insert(schema.users).values({
          id: colleague,
          email: `${colleague}@example.test`,
          name: "Kollega",
        });
        await db.insert(schema.members).values({
          id: randomUUID(),
          organizationId: orgId,
          userId: colleague,
          role: "member",
        });
        h.quantity = 1;
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);

        const update = pause();
        h.onCancel = update.hold;
        const syncing = sync(orgId);
        await update.reached;
        await verify(email, cookie);
        update.release();
        await syncing;
        // Fornyelsen er stoppet, så der er intet at regulere næste gang.
        const { syncSeatsToUsage } = await import("@/lib/billing/auto-seats");
        expect(await syncSeatsToUsage(orgId, { reason: "test" })).toMatchObject(
          {
            ok: false,
          },
        );

        expect(h.quantities).toEqual([]);
        expect(h.seatCalls).toEqual(["cancel"]);
        expect(await state(email, orgId, invitationId)).toEqual(own);
        expect(await signIn(email)).toBe(200);
        expect(await seatsUsed(orgId)).toBe(2);
        // Pladsen er betalt til slutdatoen
        expect(await maxSeats(orgId)).toBe(3);
      });

      it("fjernes den sidste ekstra bruger, stopper fornyelsen, og en ny invitation får den til at fortsætte", async () => {
        vi.stubEnv("AUTOMATIC_SEAT_STOPS", "true");
        const { orgId } = await invite({ seats: 3 });
        await paySeats(orgId);
        h.quantity = 1;
        const colleague = randomUUID();
        await db.insert(schema.users).values({
          id: colleague,
          email: `${colleague}@example.test`,
          name: "Kollega",
        });
        await db.insert(schema.members).values({
          id: colleague,
          organizationId: orgId,
          userId: colleague,
          role: "member",
        });
        const owner = await ownerCookie(orgId);

        const removed = await request(
          "organization/remove-member",
          { memberIdOrEmail: colleague, organizationId: orgId },
          owner,
        );
        expect(removed.status).toBe(200);
        await vi.waitFor(() => expect(h.seatCalls).toEqual(["cancel"]));
        expect(h.quantities).toEqual([]);

        const invited = await request(
          "organization/invite-member",
          {
            email: `${randomUUID()}@example.test`,
            role: "member",
            organizationId: orgId,
          },
          owner,
        );
        expect(invited.status).toBe(200);
        await vi.waitFor(() =>
          expect(h.seatCalls).toEqual(["cancel", "resume"]),
        );
        expect(await maxSeats(orgId)).toBe(3);
      });

      it("bekræftet, mens en anden inviteres: den nye invitation får pladsen", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        await paySeats(orgId);
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        const owner = await ownerCookie(orgId);

        const inviting = pause();
        h.onSeatsCounted = inviting.hold;
        const invited = request(
          "organization/invite-member",
          {
            email: `${randomUUID()}@example.test`,
            role: "member",
            organizationId: orgId,
          },
          owner,
        );
        await inviting.reached;
        await verify(email, cookie);
        inviting.release();
        expect((await invited).status).toBe(200);
        await sync(orgId);

        expect(h.quantities).toEqual([]);
        expect(await state(email, orgId, invitationId)).toEqual(own);
        expect(await seatsUsed(orgId)).toBe(2);
      });

      it("uden pladsabonnement gælder det loft, der er, når organisationen er låst", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);

        let verifying: Promise<Response> | undefined;
        await db.transaction(async (tx) => {
          await tx
            .select()
            .from(schema.organizations)
            .where(eq(schema.organizations.id, orgId))
            .for("update");
          await tx
            .update(schema.subscriptions)
            .set({ maxSeats: 1 })
            .where(eq(schema.subscriptions.organizationId, orgId));
          verifying = verify(email, cookie);
          // Bekræftelsen står i kø til organisationen.
          await vi.waitFor(
            async () => {
              const [{ n }] = await pg`
                SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              expect(n).toBe(1);
            },
            { timeout: 30_000, interval: 20 },
          );
        });
        await verifying;
        expect(await state(email, orgId, invitationId)).toEqual(own);
        expect(await seatsUsed(orgId)).toBe(1);
      });

      it("et medlem i en organisation med pladsabonnement beholder sin plads", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        await paySeats(orgId);
        const cookie = await signUp(email, acceptPath(invitationId));
        await expire(invitationId);
        await db.insert(schema.members).values({
          id: randomUUID(),
          organizationId: orgId,
          userId: await userId(email),
          role: "member",
        });
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toMatchObject({
          role: "member",
          otherOrgs: 0,
        });
      });

      it("en gyldig invitation giver medlemskab på sin egen plads", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 2 });
        await paySeats(orgId);
        const cookie = await signUp(email, acceptPath(invitationId));
        await verify(email, cookie);
        await sync(orgId);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(h.quantities).toEqual([]);
      });
    });

    async function domainOrg() {
      const { orgId } = await invite();
      const domain = `${randomUUID()}.test`;
      await db.insert(schema.orgVerifiedDomains).values({
        organizationId: orgId,
        domain,
        verificationToken: randomUUID(),
        status: "verified",
      });
      return { orgId, email: `ny@${domain}` };
    }

    describe("adressen hører til organisationens verificerede domæne", () => {
      it("bekræftet i en anden browser: medlem, men med en ny kode", async () => {
        const { orgId, email } = await domainOrg();
        await signUp(email);
        await connect(email);
        const res = await verify(email);
        expect(res.headers.get("set-cookie")).toContain("session_token");
        const after = await access(email);
        expect(after).toMatchObject({ ...nothingConnected, accounts: [] });
        expect(after.sessions).toHaveLength(1);
        expect((await state(email, orgId, "")).role).toBe("member");
        expect(await markers(email)).toHaveLength(0);
        await expectNewPassword(email);
      });

      it("bekræftet i samme browser: medlem, og alt beholdes", async () => {
        const { orgId, email } = await domainOrg();
        const cookie = await signUp(email);
        await connect(email);
        const before = await access(email);
        await verify(email, cookie);
        expect(await access(email)).toEqual({
          ...before,
          sessions: [expect.any(String)],
        });
        expect((await state(email, orgId, "")).role).toBe("member");
        expect(h.passwordLinks[email]).toBeUndefined();
      });

      it("en konto uden markering beholder alt", async () => {
        const { orgId, email } = await domainOrg();
        await signUp(email);
        await connect(email);
        await db.delete(schema.verifications).where(await markerOf(email));
        const before = await access(email);
        await verify(email);
        expect(await access(email)).toEqual({
          ...before,
          sessions: [expect.any(String)],
        });
        expect((await state(email, orgId, "")).role).toBe("member");
      });

      it("en organisation på et andet brand ændrer intet", async () => {
        const { orgId, email } = await domainOrg();
        await db
          .update(schema.organizations)
          .set({ brand: "timewren" })
          .where(eq(schema.organizations.id, orgId));
        await signUp(email);
        await verify(email);
        expect(await signIn(email)).toBe(200);
        expect((await state(email, orgId, "")).role).toBeNull();
      });
    });

    describe("invitationens link, når organisationen er fuld", () => {
      /** Bekræftet i tilmeldingens browser og logget ind. */
      async function confirmed(email: string, invitationId: string) {
        const cookie = await signUp(email, acceptPath(invitationId));
        return cookies(await verify(email, cookie));
      }
      const accept = (invitationId: string, cookie: string) =>
        request("organization/accept-invitation", { invitationId }, cookie);
      async function open(email: string) {
        const { appRouter } = await import("@/lib/trpc/routers");
        const caller = appRouter.createCaller({
          db,
          headers: new Headers(),
          session: { user: { id: await userId(email) } },
        } as never);
        return {
          invitations: await caller.organization.getOpenInvitations(),
          hasOrganization: (await caller.user.getProfile())?.hasOrganization,
        };
      }

      it("svarer 403 med en fast kode, og invitationen står åben", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 1 });
        const cookie = await confirmed(email, invitationId);
        const res = await accept(invitationId, cookie);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: "SEAT_LIMIT_REACHED" });
        expect(await state(email, orgId, invitationId)).toEqual(waiting);
        expect(await open(email)).toEqual({
          invitations: [
            { invitationId, organizationName: "Firma", hasSeat: false },
          ],
          hasOrganization: false,
        });
      });

      it("prøvet igen: medlem, så snart der er en plads, og kun da", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 1 });
        await db
          .update(schema.subscriptions)
          .set({ aluntaSubscriptionId: randomUUID() })
          .where(eq(schema.subscriptions.organizationId, orgId));
        const cookie = await confirmed(email, invitationId);
        for (let i = 0; i < 2; i++) {
          expect((await accept(invitationId, cookie)).status).toBe(403);
        }
        expect(await signIn(email)).toBe(200);
        expect(await state(email, orgId, invitationId)).toEqual(waiting);

        await setSeats(orgId, 2);
        expect((await open(email)).invitations[0].hasSeat).toBe(true);
        expect((await accept(invitationId, cookie)).status).toBe(200);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(await open(email)).toEqual({
          invitations: [],
          hasOrganization: true,
        });
        // Næste login bruger markeringen uden at ændre noget.
        expect(await signIn(email)).toBe(200);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(await seatsUsed(orgId)).toBe(2);
        expect(h.quantities).toEqual([]);
      });

      it.each([
        ["begge accepterer linket", false],
        ["den ene accepterer linket, den anden logger ind", true],
      ])(
        "to samtidige og én ledig plads, %s: ét nyt medlem",
        async (_name, login) => {
          const first = await invite({ seats: 1 });
          const { orgId } = first;
          const email = `${randomUUID()}@example.test`;
          const second = await inviteAgain(orgId, email);
          const one = await confirmed(first.email, first.invitationId);
          const two = await confirmed(email, second);
          await setSeats(orgId, 2);

          // Holder hver af dem, efter at pladsen er fundet, og før medlemmet
          // oprettes, så begge er i gang på samme tid.
          await pg.unsafe(`
          CREATE FUNCTION slow_accept() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN PERFORM pg_sleep(1); RETURN NEW; END $$;
          CREATE TRIGGER slow_accept BEFORE UPDATE ON invitations
            FOR EACH ROW EXECUTE FUNCTION slow_accept();`);
          try {
            await Promise.all([
              accept(first.invitationId, one),
              login ? signIn(email) : accept(second, two),
            ]);
          } finally {
            await pg.unsafe("DROP FUNCTION slow_accept CASCADE");
          }
          const rows = await db.query.members.findMany({
            where: eq(schema.members.organizationId, orgId),
          });
          expect(rows).toHaveLength(2);
          const statuses = [
            await inviteStatus(first.invitationId),
            await inviteStatus(second),
          ];
          expect(statuses.sort()).toEqual(["accepted", "pending"]);
        },
      );

      it("en konto fra en udbyder med bekræftet mail: næste login prøver igen", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 1 });
        const google = {
          provider: "google",
          emailVerified: true,
          id: randomUUID(),
        };
        await socialSignIn(email, google);
        expect(await state(email, orgId, invitationId)).toEqual(waiting);
        await socialSignIn(email, google);
        expect(await state(email, orgId, invitationId)).toEqual(waiting);

        await setSeats(orgId, 2);
        await socialSignIn(email, google);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect((await access(email)).accounts).toEqual(["google"]);
        expect(h.passwordMails).toBe(0);
      });

      describe("tilmeldt fra linket hos en udbyder, der ikke har bekræftet mailen", () => {
        async function signUpOnFull() {
          const invited = await invite({ seats: 1 });
          const { orgId, invitationId, email } = invited;
          const github = {
            id: randomUUID(),
            callbackURL: acceptPath(invitationId),
          };
          const cookie = await socialSignIn(email, github);
          expect(await state(email, orgId, invitationId)).toEqual(waiting);
          return { ...invited, github, cookie };
        }

        it("næste login prøver igen", async () => {
          const { orgId, invitationId, email, github } = await signUpOnFull();
          expect((await open(email)).invitations).toEqual([]);
          await socialSignIn(email, github);
          expect(await state(email, orgId, invitationId)).toEqual(waiting);

          await setSeats(orgId, 2);
          await socialSignIn(email, github);
          expect(await state(email, orgId, invitationId)).toEqual(joined);
          expect(await seatsUsed(orgId)).toBe(2);
          expect(await markers(email)).toHaveLength(0);
        });

        it.each([
          ["trukket tilbage", cancel],
          ["udløbet", expire],
        ])(
          "er linkets invitation %s, giver login ikke medlemskab",
          async (_name, change) => {
            const { orgId, invitationId, email, github } = await signUpOnFull();
            await setSeats(orgId, 5);
            await change(invitationId);
            await socialSignIn(email, github);
            expect((await state(email, orgId, invitationId)).role).toBeNull();
          },
        );

        it("en nyere invitation bruges først, når mailen er bekræftet", async () => {
          const { orgId, email, github, cookie } = await signUpOnFull();
          const newer = await inviteAgain(orgId, email);
          await setSeats(orgId, 5);
          await socialSignIn(email, github);
          expect((await state(email, orgId, newer)).role).toBeNull();

          await verify(email, cookie);
          expect(await state(email, orgId, newer)).toEqual({
            ...joined,
            role: "member",
          });
          expect((await access(email)).accounts).toEqual(["github"]);
        });

        it("bekræftet i en anden browser: medlem, men med en ny adgang", async () => {
          const { orgId, invitationId, email } = await signUpOnFull();
          await setSeats(orgId, 2);
          await verify(email);
          expect(await state(email, orgId, invitationId)).toEqual(joined);
          expect((await access(email)).accounts).toEqual([]);
          expect(h.passwordLinks[email]?.invited).toBe(true);
        });
      });

      it("kun egne, åbne invitationer til en bekræftet adresse vises", async () => {
        const { orgId, invitationId, email } = await invite({ seats: 1 });
        await confirmed(email, invitationId);
        const verified = (emailVerified: boolean) =>
          db
            .update(schema.users)
            .set({ emailVerified })
            .where(eq(schema.users.email, email));
        const shown = async () => (await open(email)).invitations.length;
        expect(await shown()).toBe(1);

        await verified(false);
        expect(await shown()).toBe(0);
        await verified(true);
        vi.stubEnv("REQUIRE_EMAIL_VERIFICATION", "false");
        try {
          expect(await shown()).toBe(0);
        } finally {
          vi.unstubAllEnvs();
        }

        // En bruger uden organisation, der ikke er inviteret.
        const other = `${randomUUID()}@example.test`;
        await db.insert(schema.users).values({
          id: randomUUID(),
          email: other,
          name: "Tidligere medlem",
          emailVerified: true,
        });
        expect(await open(other)).toEqual({
          invitations: [],
          hasOrganization: false,
        });

        // Den nyeste gælder: er den trukket tilbage, bruges en ældre ikke.
        const newer = await inviteAgain(orgId, email);
        await cancel(newer);
        expect(await shown()).toBe(0);
        await db
          .delete(schema.invitations)
          .where(eq(schema.invitations.id, newer));
        expect(await shown()).toBe(1);
        await expire(invitationId);
        expect(await shown()).toBe(0);
      });
    });

    describe("opslag af en brugt invitation", () => {
      async function lookup(email: string, invitationId: string) {
        const { organizationRouter } = await import(
          "@/lib/trpc/routers/organization"
        );
        return organizationRouter
          .createCaller({
            db,
            headers: new Headers(),
            session: { user: { id: await userId(email) } },
          } as never)
          .getAcceptedInvitation({ invitationId });
      }

      it("en ældre invitation, afløst af den brugte: medlem", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(email, acceptPath(invitationId));
        const newer = await inviteAgain(orgId, email);
        await verify(email, cookie);
        expect(await inviteStatus(invitationId)).toBe("canceled");
        const org = { organizationId: orgId, name: "Firma" };
        expect(await lookup(email, newer)).toEqual(org);
        expect(await lookup(email, invitationId)).toEqual(org);
      });

      it("andre invitationer giver null", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(email, acceptPath(invitationId));
        const newer = await inviteAgain(orgId, email);
        await verify(email, cookie);
        const member = eq(schema.users.email, email);

        // En kollegas annullerede invitation.
        const colleague = await inviteAgain(orgId, "kollega@example.test");
        await cancel(colleague);
        expect(await lookup(email, colleague)).toBeNull();

        // Adressen er ikke bekræftet.
        await db
          .update(schema.users)
          .set({ emailVerified: false })
          .where(member);
        expect(await lookup(email, invitationId)).toBeNull();
        await db
          .update(schema.users)
          .set({ emailVerified: true })
          .where(member);

        // Trukket tilbage uden en brugt afløser.
        await cancel(newer);
        expect(await lookup(email, invitationId)).toBeNull();

        // Medlem af en anden organisation.
        await db
          .update(schema.invitations)
          .set({ status: "accepted" })
          .where(eq(schema.invitations.id, newer));
        expect(await lookup(email, invitationId)).not.toBeNull();
        await db
          .update(schema.members)
          .set({ organizationId: (await invite()).orgId })
          .where(eq(schema.members.userId, await userId(email)));
        expect(await lookup(email, invitationId)).toBeNull();
      });
    });

    describe("fejler databasen, når tilmeldingen gemmes", () => {
      /** De første `times` forsøg på at gemme markeringen fejler. */
      async function failMarker(times: number, run: () => Promise<unknown>) {
        await pg.unsafe(`
          CREATE SEQUENCE marker_attempts;
          CREATE FUNCTION fail_marker() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF nextval('marker_attempts') <= ${times} THEN
              RAISE EXCEPTION 'test';
            END IF;
            RETURN NEW;
          END $$;
          CREATE TRIGGER fail_marker BEFORE INSERT ON verification
            FOR EACH ROW WHEN (NEW.identifier LIKE 'invited-signup:%')
            EXECUTE FUNCTION fail_marker();`);
        try {
          await run();
        } finally {
          await pg.unsafe(
            "DROP FUNCTION fail_marker CASCADE; DROP SEQUENCE marker_attempts",
          );
        }
      }

      it("en kortvarig fejl: tilmeldingen lykkes med én markering", async () => {
        const { orgId, invitationId, email } = await invite();
        let cookie = "";
        await failMarker(1, async () => {
          cookie = await signUp(email, acceptPath(invitationId));
        });
        expect(await markers(email)).toHaveLength(1);
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
      });

      it("en vedvarende fejl: kontoen findes ikke, og brugeren kan prøve igen", async () => {
        const { orgId, invitationId, email } = await invite();
        const other = `${randomUUID()}@example.test`;
        await signUp(other);
        const untouched = await access(other);
        await failMarker(1000, async () => {
          const res = await request("sign-up/email", {
            email,
            password,
            name: "Ny Kollega",
          });
          expect(res.status).toBe(500);
          // En konto, der fandtes i forvejen, røres ikke.
          await signUp(other);
        });
        expect(await userId(email)).toBe("");
        expect(h.verifyLinks[email]).toBeUndefined();
        expect(await access(other)).toEqual(untouched);
        expect(await markers(other)).toHaveLength(1);

        const cookie = await signUp(email, acceptPath(invitationId));
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(await signIn(email)).toBe(200);
      });

      it("invitationerne kan ikke læses: kontoen findes ikke, og brugeren kan prøve igen", async () => {
        const { orgId, invitationId, email } = await invite();
        const rename = (from: string, to: string) =>
          pg.unsafe(`ALTER TABLE invitations RENAME COLUMN ${from} TO ${to}`);
        await rename("role", "role_away");
        try {
          const res = await request("sign-up/email", {
            email,
            password,
            name: "Ny Kollega",
          });
          expect(res.status).toBe(500);
        } finally {
          await rename("role_away", "role");
        }
        expect(await userId(email)).toBe("");
        const cookie = await signUp(email, acceptPath(invitationId));
        await verify(email, cookie);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
      });

      it("en vedvarende fejl ved login hos en udbyder: kontoen findes ikke", async () => {
        const { email } = await invite();
        const id = randomUUID();
        await failMarker(1000, async () => {
          await expect(socialSignIn(email, { id })).rejects.toThrow();
        });
        expect(await userId(email)).toBe("");
        const accounts = await db.query.accounts.findMany({
          where: eq(schema.accounts.accountId, id),
        });
        expect(accounts).toHaveLength(0);
        await socialSignIn(email, { id });
        expect(await markers(email)).toHaveLength(1);
      });

      it("er adressen bekræftet i mellemtiden, fjernes kontoen ikke", async () => {
        const { removeNewSignup } = await import("@/lib/auth/invited-signup");
        const { email } = await invite();
        await signUp(email);
        const id = await userId(email);
        // Uden et medlemskab, så kun bekræftelsen afgør det.
        expect(
          await db.query.members.findFirst({
            where: eq(schema.members.userId, id),
          }),
        ).toBeUndefined();
        await db
          .update(schema.users)
          .set({ emailVerified: true })
          .where(eq(schema.users.id, id));
        const before = await access(email);
        await removeNewSignup(db, id);
        expect(await userId(email)).toBe(id);
        expect(await access(email)).toEqual(before);
      });

      it("henvendelser fra samme adresse er uændrede, når kontoen fjernes", async () => {
        const { email } = await invite();
        const [inbox] = await db
          .insert(schema.supportInboxes)
          .values({ name: "Support", email: `${randomUUID()}@example.test` })
          .returning();
        const [ticket] = await db
          .insert(schema.supportTickets)
          .values({
            subject: "Spørgsmål",
            senderEmail: email,
            senderName: "Afsender",
            inboxId: inbox.id,
          })
          .returning();
        await db.insert(schema.supportMessages).values({
          ticketId: ticket.id,
          direction: "inbound",
          fromEmail: email,
          fromName: "Afsender",
          body: "Hej",
        });
        await db
          .insert(schema.feedbackSubmissions)
          .values({ contactEmail: email, type: "feedback", message: "Hej" });
        const contacts = async () => ({
          ticket: await db.query.supportTickets.findFirst({
            where: eq(schema.supportTickets.id, ticket.id),
          }),
          messages: await db.query.supportMessages.findMany({
            where: eq(schema.supportMessages.ticketId, ticket.id),
          }),
          feedback: await db.query.feedbackSubmissions.findMany({
            where: eq(schema.feedbackSubmissions.contactEmail, email),
          }),
        });
        const before = await contacts();
        expect(before.messages).toHaveLength(1);
        expect(before.feedback).toHaveLength(1);

        await failMarker(1000, async () => {
          const res = await request("sign-up/email", {
            email,
            password,
            name: "Ny Kollega",
          });
          expect(res.status).toBe(500);
        });
        expect(await userId(email)).toBe("");
        expect(await contacts()).toEqual(before);
      });
    });

    describe("kontoen er ældre end invitationen", () => {
      it("bekræftet i en anden browser: ny kode, og invitationen står åben", async () => {
        const { orgId } = await invite();
        const email = `${randomUUID()}@example.test`;
        await signUp(email);
        const id = await inviteAgain(orgId, email);
        await verify(email);
        expect(await state(email, orgId, id)).toEqual({
          ...waiting,
          otherOrgs: 1,
        });
        await expectNewPassword(email);
        expect(await markers(email)).toHaveLength(0);
      });

      it("bekræftet i samme browser: koden gælder", async () => {
        const { orgId } = await invite();
        const email = `${randomUUID()}@example.test`;
        const cookie = await signUp(email);
        const id = await inviteAgain(orgId, email);
        await verify(email, cookie);
        expect(await inviteStatus(id)).toBe("pending");
        expect(await signIn(email)).toBe(200);
        expect(h.passwordLinks[email]).toBeUndefined();
      });

      it("uden en invitation gælder koden, også i en anden browser", async () => {
        const email = `${randomUUID()}@example.test`;
        await signUp(email);
        await verify(email);
        expect(await signIn(email)).toBe(200);
        expect(h.passwordLinks[email]).toBeUndefined();
        expect(await markers(email)).toHaveLength(0);
      });
    });

    describe("nulstillet kode før bekræftelsen", () => {
      it("koden fra mailen gælder også i en anden browser", async () => {
        const { orgId, invitationId, email } = await invite();
        await signUp(email);
        const newPassword = await resetByMail(email);
        await verify(email);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(await signIn(email, newPassword)).toBe(200);
        expect(await signIn(email)).toBe(401);
        expect(h.passwordLinks[email]).toBeUndefined();
      });

      it("kun koden beholdes, ikke andre loginmetoder", async () => {
        const { email } = await invite();
        await socialSignIn(email);
        await connect(email);
        const newPassword = await resetByMail(email);
        await verify(email);
        const after = await access(email);
        expect(after).toMatchObject({
          ...nothingConnected,
          accounts: ["credential"],
        });
        expect(after.sessions).toHaveLength(1);
        expect(await signIn(email, newPassword)).toBe(200);
        expect(h.passwordLinks[email]).toBeUndefined();
      });

      it("nulstillet via SMS, bekræftet i en anden browser: ny kode", async () => {
        const { email } = await invite();
        await socialSignIn(email);
        const phoneNumber = await connect(email);
        await resetByMail(email);
        await request("phone-number/request-password-reset", { phoneNumber });
        const [code] = await db
          .select()
          .from(schema.verifications)
          .where(
            eq(
              schema.verifications.identifier,
              `phone-number-reset-${phoneNumber}`,
            ),
          );
        const newPassword = randomUUID();
        const res = await request("phone-number/reset-password", {
          phoneNumber,
          newPassword,
          otp: code.value.split(":")[0],
        });
        expect(res.status).toBe(200);
        await verify(email);
        expect((await access(email)).accounts).toEqual([]);
        expect(await signIn(email, newPassword)).toBe(401);
        expect(h.passwordLinks[email]?.invited).toBe(true);
      });
    });

    describe("login hos en udbyder, der ikke har bekræftet adressen", () => {
      it.each([
        ["før", true],
        ["efter", false],
      ])(
        "invitation %s tilmeldingen, bekræftet i en anden browser: ny adgang",
        async (_name, invitedFirst) => {
          const { orgId } = await invite();
          const email = `${randomUUID()}@example.test`;
          let id = invitedFirst ? await inviteAgain(orgId, email) : "";
          await socialSignIn(email);
          await connect(email);
          if (!invitedFirst) id = await inviteAgain(orgId, email);
          const before = await access(email);
          expect(before.sessions).toHaveLength(1);

          const res = await verify(email);
          expect(res.headers.get("set-cookie")).toContain("session_token");
          const after = await access(email);
          expect(after).toMatchObject({ ...nothingConnected, accounts: [] });
          expect(after.sessions).toHaveLength(1);
          expect(after.sessions).not.toEqual(before.sessions);
          expect(await state(email, orgId, id)).toEqual({
            ...waiting,
            otherOrgs: 1,
          });
          await expectNewPassword(email);
          expect(await markers(email)).toHaveLength(0);
        },
      );

      it.each(["signup_browser", "session_token"])(
        "bekræftet i en browser med %s: alt beholdes",
        async (name) => {
          const { orgId, invitationId, email } = await invite();
          const cookie = only(await socialSignIn(email), name);
          expect(cookie).not.toBe("");
          await connect(email);
          const before = await access(email);
          await verify(email, cookie);
          const after = await access(email);
          expect(after).toEqual({ ...before, sessions: expect.anything() });
          expect(after.sessions).toEqual(
            expect.arrayContaining(before.sessions),
          );
          expect(await state(email, orgId, invitationId)).toEqual({
            ...waiting,
            otherOrgs: 1,
          });
          expect(h.passwordLinks[email]).toBeUndefined();
          expect(await markers(email)).toHaveLength(0);
        },
      );

      it("bekræftet i en anden brugers browser: ny adgang", async () => {
        const { email } = await invite();
        await socialSignIn(email);
        const other = await socialSignIn(`${randomUUID()}@example.test`);
        await verify(email, other);
        expect((await access(email)).accounts).toEqual([]);
      });

      it.each([
        ["udløbet", { expiresAt: new Date(0) }],
        ["support-ejet", { impersonatedBy: randomUUID() }],
      ])(
        "bekræftet i en browser med en %s session: ny adgang",
        async (_name, change) => {
          const { email } = await invite();
          const cookie = only(await socialSignIn(email), "session_token");
          await db
            .update(schema.sessions)
            .set(change)
            .where(eq(schema.sessions.userId, await userId(email)));
          await verify(email, cookie);
          expect((await access(email)).accounts).toEqual([]);
        },
      );

      it("uden en invitation beholdes alt", async () => {
        const email = `${randomUUID()}@example.test`;
        await socialSignIn(email);
        await connect(email);
        const before = await access(email);
        await verify(email);
        const after = await access(email);
        expect(after).toEqual({ ...before, sessions: expect.anything() });
        expect(after.sessions).toEqual(expect.arrayContaining(before.sessions));
        expect(await markers(email)).toHaveLength(0);
      });

      it("bekræfter udbyderen adressen senere, beholdes den konto", async () => {
        const { invitationId, email } = await invite();
        const id = randomUUID();
        await socialSignIn(email, { id });
        await connect(email);
        await db.insert(schema.accounts).values({
          id: randomUUID(),
          userId: await userId(email),
          providerId: "discord",
          accountId: randomUUID(),
        });
        const before = await access(email);
        await socialSignIn(email, { id, emailVerified: true });
        const after = await access(email);
        expect(after).toMatchObject({
          ...nothingConnected,
          accounts: ["github"],
        });
        expect(after.sessions).toHaveLength(1);
        expect(after.sessions).not.toEqual(before.sessions);
        expect(h.passwordLinks[email]).toBeUndefined();
        expect(await inviteStatus(invitationId)).toBe("pending");
        // Næste login finder den samme konto.
        await socialSignIn(email, { id, emailVerified: true });
      });

      it("Microsoft-login i organisationens tenant: medlem, og alt beholdes", async () => {
        const { orgId } = await invite();
        const domain = `${randomUUID()}.test`;
        const email = `ny@${domain}`;
        const tid = randomUUID();
        await db
          .update(schema.organizations)
          .set({ ssoTenantId: tid })
          .where(eq(schema.organizations.id, orgId));
        await db.insert(schema.orgVerifiedDomains).values({
          organizationId: orgId,
          domain,
          verificationToken: randomUUID(),
          status: "verified",
        });
        const other = await invite();
        await inviteAgain(other.orgId, email);
        await socialSignIn(email, {
          provider: "microsoft-entra-id",
          claims: { tid, preferred_username: email },
        });
        expect((await state(email, orgId, "")).role).toBe("member");
        expect(await markers(email)).toHaveLength(0);
        await verify(email);
        expect((await access(email)).accounts).toEqual(["microsoft-entra-id"]);
      });

      describe("organisationen kræver login med Microsoft", () => {
        const provider = "microsoft-entra-id";
        async function ssoOrg({
          tenant,
          seats,
        }: {
          tenant: boolean;
          seats: number;
        }) {
          const { orgId } = await invite({ seats });
          const domain = `${randomUUID()}.test`;
          const tid = randomUUID();
          await db
            .update(schema.organizations)
            .set({
              ssoTenantId: tenant ? tid : null,
              requireSsoForDomains: true,
            })
            .where(eq(schema.organizations.id, orgId));
          await db.insert(schema.orgVerifiedDomains).values({
            organizationId: orgId,
            domain,
            verificationToken: randomUUID(),
            status: "verified",
          });
          return { orgId, tid, email: `ny@${domain}` };
        }

        it.each([
          ["organisationen er fuld", { tenant: true, seats: 1 }, null],
          [
            "organisationen har ingen tenant",
            { tenant: false, seats: 5 },
            "member",
          ],
        ])(
          "%s, bekræftet i en anden browser: Microsoft-login virker stadig",
          async (_name, org, role) => {
            const { orgId, tid, email } = await ssoOrg(org);
            const login = {
              id: randomUUID(),
              provider,
              claims: { tid, preferred_username: email },
            };
            await socialSignIn(email, login);
            await connect(email);
            expect((await state(email, orgId, "")).role).toBeNull();

            await verify(email);
            expect(await access(email)).toMatchObject({
              ...nothingConnected,
              accounts: [provider],
            });
            expect(h.passwordLinks[email]).toBeUndefined();
            expect(await markers(email)).toHaveLength(0);

            // Samme konto, og organisationens regler for indmeldelse gælder.
            const id = await userId(email);
            await socialSignIn(email, login);
            expect(await userId(email)).toBe(id);
            expect((await access(email)).accounts).toEqual([provider]);
            expect((await state(email, orgId, "")).role).toBe(role);
          },
        );

        it("en konto fra en anden tenant følger den almindelige regel", async () => {
          const { orgId, email } = await ssoOrg({ tenant: true, seats: 5 });
          await socialSignIn(email, {
            provider,
            claims: { tid: randomUUID(), preferred_username: email },
          });
          await verify(email);
          expect((await access(email)).accounts).toEqual([]);
          expect((await state(email, orgId, "")).role).toBeNull();
        });
      });
    });

    it.each([
      ["med", true],
      ["uden", false],
    ])(
      "opdateringer af en bekræftet konto ændrer ikke adgangen, %s ventende invitation",
      async (_name, invited) => {
        const { auth } = await import("@/lib/auth");
        const { orgId } = await invite();
        const email = `${randomUUID()}@example.test`;
        const cookie = await signUp(email);
        await verify(email, cookie);
        expect(await signIn(email)).toBe(200);
        await connect(email);
        // Login i testen har ingen 2FA-kode.
        await db
          .update(schema.users)
          .set({ twoFactorEnabled: false })
          .where(eq(schema.users.email, email));
        if (invited) await inviteAgain(orgId, email);
        const before = await access(email);

        const { internalAdapter } = await auth.$context;
        const id = await userId(email);
        await internalAdapter.updateUser(id, { name: "Nyt navn" });
        await internalAdapter.updateUser(id, { emailVerified: true });
        await verify(email);
        expect(await access(email)).toEqual(before);
        expect(await signIn(email)).toBe(200);
        const after = await access(email);
        expect(after).toEqual({ ...before, sessions: expect.anything() });
        expect(after.sessions).toEqual(expect.arrayContaining(before.sessions));
        expect(h.passwordLinks[email]).toBeUndefined();
      },
    );

    const markerOf = async (email: string) =>
      eq(
        schema.verifications.identifier,
        `invited-signup:${await userId(email)}`,
      );

    it("en konto uden markering beholder alt", async () => {
      const { orgId } = await invite();
      const email = `${randomUUID()}@example.test`;
      await signUp(email);
      await connect(email);
      await db.delete(schema.verifications).where(await markerOf(email));
      await inviteAgain(orgId, email);
      const before = await access(email);
      await verify(email);
      expect(await access(email)).toEqual({
        ...before,
        sessions: [expect.any(String)],
      });
    });

    it("et navneskift vurderer ikke adgangen, heller ikke med en ubrugt markering", async () => {
      const { auth } = await import("@/lib/auth");
      const { email } = await invite();
      const cookie = only(await socialSignIn(email), "session_token");
      await connect(email);
      // Bekræftet uden om appen, så markeringen er der endnu.
      await db
        .update(schema.users)
        .set({ emailVerified: true })
        .where(eq(schema.users.email, email));
      const before = await access(email);
      expect((await request("update-user", { name: "A" }, cookie)).status).toBe(
        200,
      );
      const { internalAdapter } = await auth.$context;
      await internalAdapter.updateUser(await userId(email), { name: "B" });
      expect(await access(email)).toEqual(before);
      expect(h.passwordLinks[email]).toBeUndefined();
    });

    it("en markering uden de nye felter læses som før", async () => {
      const { orgId, invitationId, email } = await invite();
      await signUp(email);
      await db
        .update(schema.verifications)
        .set({ value: JSON.stringify({ invitationId, keepPassword: false }) })
        .where(await markerOf(email));
      await verify(email);
      expect(await state(email, orgId, invitationId)).toEqual(joined);
      await expectNewPassword(email);
    });

    it("bekræftet i admin: en konto fra en udbyder beholder alt", async () => {
      const { joinAfterVerification } = await import("@/lib/auth");
      const { email } = await invite();
      await socialSignIn(email);
      await connect(email);
      const before = await access(email);
      const [user] = await db
        .update(schema.users)
        .set({ emailVerified: true })
        .where(eq(schema.users.email, email))
        .returning();
      await joinAfterVerification(user, { keepPassword: true });
      expect(await access(email)).toEqual(before);
      expect(await markers(email)).toHaveLength(0);
    });

    describe("fejler vurderingen ved bekræftelsen, sker den ved næste login", () => {
      /** Markeringen kan ikke bruges, mens `run` kører. */
      async function failReview(run: () => Promise<unknown>) {
        await pg.unsafe(`
          CREATE FUNCTION fail_review() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'test'; END IF;
            IF NEW.value::jsonb->>'keepPassword' = 'true' THEN
              RAISE EXCEPTION 'test';
            END IF;
            RETURN NEW;
          END $$;
          CREATE TRIGGER fail_review BEFORE UPDATE OR DELETE ON verification
            FOR EACH ROW WHEN (OLD.identifier LIKE 'invited-signup:%')
            EXECUTE FUNCTION fail_review();`);
        try {
          await run();
        } finally {
          await pg.unsafe("DROP FUNCTION fail_review CASCADE");
        }
      }
      const isSignedIn = async (cookie: string) => {
        const res = await request("get-session", undefined, cookie);
        return Boolean(((await res.json()) as { user?: unknown } | null)?.user);
      };
      const passwordLogin = async (email: string, code = password) =>
        cookies(await request("sign-in/email", { email, password: code }));

      it("bekræftet i tilmeldingens browser: medlem, og koden og sessionen gælder", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await signUp(email);
        await failReview(() => verify(email, cookie));
        expect(await state(email, orgId, invitationId)).toEqual(waiting);
        const session = await passwordLogin(email);
        expect(await isSignedIn(session)).toBe(true);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        expect(h.passwordLinks[email]).toBeUndefined();
        expect(await signIn(email)).toBe(200);
      });

      it("bekræftet i tilmeldingens browser: en konto fra en udbyder beholder alt", async () => {
        const { email } = await invite();
        const id = randomUUID();
        const cookie = await socialSignIn(email, { id });
        await connect(email);
        await failReview(() => verify(email, cookie));
        const before = await access(email);
        const session = await socialSignIn(email, { id });
        expect(await isSignedIn(session)).toBe(true);
        const after = await access(email);
        expect(after).toEqual({ ...before, sessions: expect.anything() });
        expect(after.sessions).toEqual(expect.arrayContaining(before.sessions));
        expect(h.passwordLinks[email]).toBeUndefined();
        expect(await markers(email)).toHaveLength(0);
      });

      it.each([
        ["samme konto: login og session gælder", true],
        ["en anden konto hos udbyderen: dens session gælder ikke", false],
      ])("bekræftet af udbyderen, %s", async (_name, same) => {
        const { email } = await invite();
        const id = randomUUID();
        const otherId = randomUUID();
        await socialSignIn(email, { id });
        await connect(email);
        await db.insert(schema.accounts).values({
          id: randomUUID(),
          userId: await userId(email),
          providerId: "github",
          accountId: otherId,
        });
        await failReview(() =>
          socialSignIn(email, { id, emailVerified: true }),
        );
        const session = await socialSignIn(email, { id: same ? id : otherId });
        expect(await isSignedIn(session)).toBe(same);
        expect(await access(email)).toMatchObject({
          ...nothingConnected,
          accounts: ["github"],
        });
        const [kept] = await db.query.accounts.findMany({
          where: eq(schema.accounts.userId, await userId(email)),
        });
        expect(kept.accountId).toBe(id);
        expect(h.passwordLinks[email]).toBeUndefined();
        expect(await markers(email)).toHaveLength(0);
      });

      it("bekræftet i en anden browser: ny kode", async () => {
        const { orgId, invitationId, email } = await invite();
        await signUp(email);
        await failReview(() => verify(email));
        expect(await isSignedIn(await passwordLogin(email))).toBe(false);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        await expectNewPassword(email);
      });

      it("domænet melder først ind, når adgangen er vurderet", async () => {
        const { orgId, email } = await domainOrg();
        await signUp(email);
        await failReview(async () => {
          await verify(email);
          await passwordLogin(email);
        });
        expect((await state(email, orgId, "")).role).toBeNull();
        expect(await markers(email)).toHaveLength(1);
        expect(await isSignedIn(await passwordLogin(email))).toBe(false);
        expect((await state(email, orgId, "")).role).toBe("member");
        await expectNewPassword(email);
      });

      it("invitationen kan først accepteres, når adgangen er vurderet", async () => {
        const { orgId, invitationId, email } = await invite();
        const cookie = await socialSignIn(email, { emailVerified: false });
        await failReview(() => verify(email));
        expect(await markers(email)).toHaveLength(1);
        const res = await request(
          "organization/accept-invitation",
          { invitationId },
          cookie,
        );
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: "SIGN_IN_AGAIN" });
        expect(await state(email, orgId, invitationId)).toMatchObject({
          role: null,
          invitation: "pending",
        });
      });

      it("bekræftet i en anden browser: koden fra mailen og dens session gælder", async () => {
        const { email } = await invite();
        await signUp(email);
        const newPassword = await resetByMail(email);
        await failReview(() => verify(email));
        const before = await access(email);
        const session = await passwordLogin(email, newPassword);
        expect(await isSignedIn(session)).toBe(true);
        const after = await access(email);
        expect(after.accounts).toEqual(["credential"]);
        expect(after.sessions).toHaveLength(1);
        expect(before.sessions).not.toContain(after.sessions[0]);
      });

      it("login fra et link i mailen: sessionen gælder, og koden er ny", async () => {
        const { orgId, invitationId, email } = await invite();
        await signUp(email);
        await failReview(() => verify(email));
        await request("sign-in/magic-link", { email, callbackURL: "/" });
        const task = vi.mocked(after).mock.lastCall?.[0];
        if (typeof task === "function") await task();
        const res = await request(h.magicLinks[email]);
        expect(await isSignedIn(cookies(res))).toBe(true);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
        await expectNewPassword(email);
      });

      it("den første afgørelse gælder", async () => {
        const { joinAfterVerification } = await import("@/lib/auth");
        const { email } = await invite();
        await signUp(email);
        const id = await userId(email);
        await failReview(() => verify(email));
        await joinAfterVerification(
          { id, emailVerified: true },
          { keepPassword: true },
        );
        await expectNewPassword(email);
      });
    });

    it.each([
      ["samme", "timetrack", []],
      ["et andet", "timewren", ["credential"]],
    ])(
      "flere brands: en invitation på %s brand",
      async (_name, brand, accountsAfter) => {
        const { completeInvitedSignup } = await import(
          "@/lib/auth/invited-signup"
        );
        const { orgId } = await invite();
        await db
          .update(schema.organizations)
          .set({ brand })
          .where(eq(schema.organizations.id, orgId));
        const email = `${randomUUID()}@example.test`;
        await signUp(email);
        await inviteAgain(orgId, email);
        vi.stubEnv("MULTIBRAND_ENABLED", "1");
        vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
        try {
          await completeInvitedSignup(db, await userId(email), {});
        } finally {
          vi.unstubAllEnvs();
        }
        expect((await access(email)).accounts).toEqual(accountsAfter);
      },
    );

    describe("socialt login", () => {
      const socialSignUp = (
        email: string,
        emailVerified: boolean,
        callbackURL?: string,
      ) =>
        socialSignIn(email, { provider: "google", emailVerified, callbackURL });

      it("med bekræftet mail giver medlemskab med det samme", async () => {
        const { orgId, invitationId, email } = await invite();
        await socialSignUp(email, true);
        expect(await state(email, orgId, invitationId)).toEqual(joined);
      });

      it("uden bekræftet mail giver et eget arbejdsområde, og linket virker stadig", async () => {
        const { orgId, invitationId, email } = await invite();
        await socialSignUp(email, false);
        expect(await state(email, orgId, invitationId)).toEqual({
          ...waiting,
          otherOrgs: 1,
        });
      });

      it("fra invitationens link giver medlemskab, også når udbyderen ikke har bekræftet mailen", async () => {
        const { orgId, invitationId, email } = await invite();
        await socialSignUp(email, false, acceptPath(invitationId));
        expect(await state(email, orgId, invitationId)).toEqual(joined);
      });
    });
  },
);
