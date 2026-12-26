/**
 * Mails, når et opsagt abonnement slutter (#1298), mod en rigtig database: hele
 * den daglige kørsel, fra udvælgelsen til mailtransporten. Kun Alunta og
 * transporten er stubbet.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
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
import { db } from "@/lib/db";
import {
  emailDeliveryLogs,
  emailPreferences,
  members,
  organizations,
  sentEmails,
  subscriptions,
  users,
} from "@/lib/db/schema";

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BRAND = "timetrack";
  return {
    sends: [] as { to: string; subject: string; html: string }[],
    respond: undefined as (() => unknown) | undefined,
    /** Kører, når mailen skrives: efter udvælgelsen, før afsendelsen. */
    meanwhile: undefined as (() => Promise<unknown>) | undefined,
    alunta: new Map<
      string,
      { status: string; end_date: string | null; end_reason?: string }
    >(),
    aluntaCalls: 0,
  };
});

vi.mock("@/lib/cron/log-cron-run", () => ({
  // Uden overlap-vagten: to kørsler må mødes i afsendelsen.
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/utils/sentry", async (orig) => ({
  ...(await orig<typeof import("@/lib/utils/sentry")>()),
  captureRouteError: () => {},
  captureCronErrors: () => {},
}));
vi.mock("@/lib/alunta", () => ({
  alunta: {
    subscriptions: {
      get: async (uuid: string) => {
        h.aluntaCalls++;
        const data = h.alunta.get(uuid);
        if (!data) throw new Error("Alunta API 404: not found");
        if (data.status === "down") throw new Error("Alunta API 503");
        return { data: { uuid, ...data } };
      },
    },
  },
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@example.com",
  PERSONAL_FROM_EMAIL: "mads@example.com",
  resend: {
    emails: {
      send: async (mail: { to: string; subject: string; html: string }) => {
        h.sends.push(mail);
        return h.respond?.() ?? { data: { id: randomUUID() }, error: null };
      },
    },
  },
}));
vi.mock("@/lib/email/transport", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/transport")>()),
  isMailAvailable: () => true,
}));
vi.mock("@/lib/email/render-email", async (orig) => {
  const real = await orig<typeof import("@/lib/email/render-email")>();
  return {
    ...real,
    renderEmail: async (element: Parameters<typeof real.renderEmail>[0]) => {
      const mail = await real.renderEmail(element);
      await h.meanwhile?.();
      return mail;
    },
  };
});

const { GET } = await import("./route");

const run = () =>
  (GET as unknown as (r: Request) => Promise<{ itemsFailed: number }>)(
    new Request("http://localhost/api/cron/trial-reminder"),
  );

// 09:00 i København
const DAILY = new Date("2026-12-18T08:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(DAILY.getTime() + d * DAY);
const ON = "2026-11-01T00:00:00+01:00";

type Sub = Partial<typeof subscriptions.$inferInsert>;

interface Options {
  /** Hvad Alunta svarer; null = abonnementet findes ikke. */
  alunta?: {
    status: string;
    end_date: string | null;
    end_reason?: string;
  } | null;
  role?: string;
  user?: Partial<typeof users.$inferInsert>;
  org?: Partial<typeof organizations.$inferInsert>;
  prefs?: Partial<typeof emailPreferences.$inferInsert>;
}

const running: Sub = {
  status: "active",
  cancelAtPeriodEnd: true,
  canceledAt: day(-20),
  cancellationReasonAt: day(-20),
};
const over: Sub = { ...running, status: "canceled" };
const ENDING = {
  alunta: { status: "under_cancellation", end_date: day(6.5).toISOString() },
};
const ENDED = {
  alunta: { status: "ended", end_date: day(-1).toISOString() },
};

async function addAccount(sub: Sub, opts: Options) {
  const id = `pe-${randomUUID()}`;
  const email = opts.user?.email ?? `${id}@kunde-post.dk`;
  const orgId = `org-${id}`;
  const aluntaId = randomUUID();
  await db.insert(users).values({
    id,
    name: "Mette Eksempel",
    emailVerified: true,
    signupReminders: null,
    createdAt: day(-400),
    ...opts.user,
    email,
  } as never);
  await db.insert(organizations).values({
    id: orgId,
    name: "Firma",
    slug: orgId,
    createdAt: day(-400),
    ...opts.org,
  } as never);
  await db.insert(members).values({
    id: `member-${id}`,
    organizationId: orgId,
    userId: id,
    role: opts.role ?? "owner",
    createdAt: day(-400),
  } as never);
  if (opts.prefs) {
    await db.insert(emailPreferences).values({ userId: id, ...opts.prefs });
  }
  if (opts.alunta) h.alunta.set(aluntaId, opts.alunta);
  const [row] = await db
    .insert(subscriptions)
    .values({
      userId: id,
      organizationId: orgId,
      billingCycle: "monthly",
      status: "active",
      planTier: "solo",
      isTrial: false,
      trialEndsAt: day(-300),
      aluntaSubscriptionId: aluntaId,
      ...sub,
    })
    .returning({ id: subscriptions.id });
  return { id, email, orgId, aluntaId, subscriptionId: row.id };
}
type Account = Awaited<ReturnType<typeof addAccount>>;

const mailsTo = (account: Account) =>
  h.sends.filter((mail) => mail.to === account.email);

const log = (account: Account) =>
  db
    .select({
      type: emailDeliveryLogs.templateType,
      status: emailDeliveryLogs.status,
      error: emailDeliveryLogs.errorMessage,
    })
    .from(emailDeliveryLogs)
    .where(
      and(
        inArray(emailDeliveryLogs.templateType, ["plan_ending", "plan_ended"]),
        eq(emailDeliveryLogs.userId, account.id),
      ),
    );

const sentTypes = async (account: Account) =>
  (
    await db
      .select({ type: sentEmails.emailType })
      .from(sentEmails)
      .where(eq(sentEmails.userId, account.id))
  ).map((row) => row.type);

describe.skipIf(process.env.TT_DB_TESTS !== "1")(
  "trial-reminder: når et opsagt abonnement slutter (#1298)",
  () => {
    beforeAll(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });
    beforeEach(() => {
      vi.setSystemTime(DAILY);
      vi.stubEnv("ALUNTA_API_KEY", "test-billing");
      vi.stubEnv("PLAN_END_NOTICE_FROM", ON);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
      h.sends = [];
      h.respond = undefined;
      h.meanwhile = undefined;
      h.alunta.clear();
      h.aluntaCalls = 0;
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      // Hver test har sin egen befolkning
      await db.delete(subscriptions);
    });
    afterAll(() => {
      vi.useRealTimers();
    });

    it("sends one mail before the end and one after it", async () => {
      const account = await addAccount(running, ENDING);
      await run();
      expect(mailsTo(account)).toHaveLength(1);
      const [before] = mailsTo(account);
      expect(before.subject).toBe(
        "Dit abonnement på TimeTrack slutter den 24. december 2026",
      );
      expect(before.html).toContain(
        'href="https://app.example.com/dashboard/settings/data"',
      );
      // Ingen salgslink: hverken planer eller abonnementssiden
      expect(before.html).not.toContain("settings/subscription");

      // Aluntas webhook sætter rækken på Gratis, når perioden er slut
      await db
        .update(subscriptions)
        .set({ status: "canceled" })
        .where(eq(subscriptions.id, account.subscriptionId));
      h.alunta.set(account.aluntaId, {
        ...ENDING.alunta,
        status: "ended",
      });
      for (const later of [7, 8, 9]) {
        vi.setSystemTime(day(later));
        await run();
      }
      expect(mailsTo(account).map((mail) => mail.subject)).toEqual([
        before.subject,
        "Dit abonnement på TimeTrack er slut",
      ]);
      expect(mailsTo(account)[1].html).toContain("24. december 2026");
      expect(await sentTypes(account)).toEqual(["plan_ending", "plan_ended"]);
    });

    it.each([
      ["no value", undefined],
      ["an empty value", ""],
      ["1", "1"],
      ["true", "true"],
      ["a day that does not exist", "2027-13-40"],
      ["words", "i morgen"],
      ["a date without a time", "2026-11-01"],
      ["a date in the future", "2026-12-19T00:00:00+01:00"],
    ])("is switched off with %s", async (_name, value) => {
      vi.stubEnv("PLAN_END_NOTICE_FROM", value);
      const accounts = [
        await addAccount(running, ENDING),
        await addAccount(over, ENDED),
      ];
      await run();
      expect(h.sends).toEqual([]);
      expect(h.aluntaCalls).toBe(0);
      for (const account of accounts) expect(await log(account)).toEqual([]);
    });

    it("ignores cancellations made before the start date", async () => {
      vi.stubEnv("PLAN_END_NOTICE_FROM", day(-20).toISOString());
      const onTheDate = await addAccount(running, ENDING);
      const justBefore = new Date(day(-20).getTime() - 1000);
      await addAccount(
        { ...running, canceledAt: justBefore, cancellationReasonAt: null },
        ENDING,
      );
      // Webhooken skrev en ny dato, men kunden sagde op før
      await addAccount({ ...over, cancellationReasonAt: justBefore }, ENDED);
      await run();
      expect(h.sends.map((mail) => mail.to)).toEqual([onTheDate.email]);
    });

    it("two runs at the same time send one mail per customer", async () => {
      const accounts = [
        await addAccount(running, ENDING),
        await addAccount(over, ENDED),
      ];
      // Begge kørsler har valgt kunden og skrevet mailen, før nogen sender
      let waiting = 0;
      let release = () => {};
      let gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      h.meanwhile = async () => {
        const mine = gate;
        if (++waiting % 2 === 0) {
          release();
          gate = new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        await mine;
      };
      await Promise.all([run(), run()]);
      expect(waiting).toBe(accounts.length * 2);
      for (const account of accounts) {
        expect(mailsTo(account)).toHaveLength(1);
        expect(await sentTypes(account)).toHaveLength(1);
      }
    });

    it("a new cancellation after a resumed plan gets its own mails", async () => {
      const account = await addAccount(over, ENDED);
      await run();
      vi.setSystemTime(day(60));
      await db
        .update(subscriptions)
        .set({ canceledAt: day(30), cancellationReasonAt: day(30) })
        .where(eq(subscriptions.id, account.subscriptionId));
      h.alunta.set(account.aluntaId, {
        status: "ended",
        end_date: day(59).toISOString(),
      });
      await run();
      await run();
      expect(mailsTo(account)).toHaveLength(2);
    });

    it("does not repeat a run that died after the reservation", async () => {
      const account = await addAccount(over, ENDED);
      h.respond = () => {
        throw new Error("proces dræbt");
      };
      expect((await run()).itemsFailed).toBe(1);
      expect(await log(account)).toEqual([
        {
          type: "plan_ended",
          status: "failed",
          error: "delivery outcome unknown",
        },
      ]);
      // Nåede kørslen ikke engang at skrive udfaldet, står den som "sending"
      for (const status of ["failed", "sending"]) {
        await db
          .update(emailDeliveryLogs)
          .set({ status })
          .where(eq(emailDeliveryLogs.userId, account.id));
        h.sends = [];
        h.respond = undefined;
        vi.setSystemTime(day(1));
        await run();
        expect(h.sends).toEqual([]);
      }
    });

    it("tries again the next day when the provider clearly refused", async () => {
      const account = await addAccount(over, ENDED);
      h.respond = () => ({
        data: null,
        error: { statusCode: 429, message: "slow down" },
      });
      await run();
      expect(await sentTypes(account)).toEqual([]);
      h.respond = undefined;
      h.sends = [];
      vi.setSystemTime(day(1));
      await run();
      expect(mailsTo(account)).toHaveLength(1);
      expect(await log(account)).toEqual([
        { type: "plan_ended", status: "sent", error: null },
      ]);
    });

    it("one failing lookup does not stop the others", async () => {
      await addAccount(over, {
        alunta: { status: "down", end_date: null },
      });
      const account = await addAccount(over, ENDED);
      expect((await run()).itemsFailed).toBe(1);
      expect(h.sends.map((mail) => mail.to)).toEqual([account.email]);
    });

    it.each<[string, (a: Account) => unknown]>([
      [
        "resumes the plan here",
        (a) =>
          db
            .update(subscriptions)
            .set({ cancelAtPeriodEnd: false, canceledAt: null })
            .where(eq(subscriptions.id, a.subscriptionId)),
      ],
      [
        "resumes the plan at Alunta",
        (a) => h.alunta.set(a.aluntaId, { status: "active", end_date: null }),
      ],
      [
        "gets another end date",
        (a) =>
          h.alunta.set(a.aluntaId, {
            ...ENDING.alunta,
            end_date: day(5).toISOString(),
          }),
      ],
      [
        "turns the emails off",
        (a) =>
          db
            .insert(emailPreferences)
            .values({ userId: a.id, dripEmails: false }),
      ],
      [
        "is blocked",
        (a) => db.update(users).set({ banned: true }).where(eq(users.id, a.id)),
      ],
      [
        "changes address",
        (a) =>
          db
            .update(users)
            .set({ email: `ny-${a.email}` })
            .where(eq(users.id, a.id)),
      ],
      [
        "the mail is switched off",
        () => vi.stubEnv("PLAN_END_NOTICE_FROM", ""),
      ],
    ])(
      "stops when, after the selection, the customer %s",
      async (_n, change) => {
        const account = await addAccount(running, ENDING);
        h.meanwhile = async () => {
          await change(account);
        };
        await run();
        expect(h.sends).toEqual([]);
        expect(await sentTypes(account)).toEqual([]);
        expect(await log(account)).toEqual([
          { type: "plan_ending", status: "skipped", error: null },
        ]);
      },
    );

    it.each<[string, Sub, Options]>([
      [
        "resumed at Alunta, unknown here",
        running,
        { alunta: { status: "active", end_date: null } },
      ],
      [
        "resumed here",
        { ...running, cancelAtPeriodEnd: false, canceledAt: null },
        ENDING,
      ],
      ["unknown at Alunta", over, { alunta: null }],
      [
        "no end date at Alunta",
        over,
        { alunta: { status: "ended", end_date: null } },
      ],
      [
        "stopped at Alunta for non-payment",
        over,
        { alunta: { ...ENDED.alunta, end_reason: "payment_failure" } },
      ],
      ["already on Free before the end", over, ENDING],
      ["cancelled in the trial", { ...over, trialEndsAt: day(-1) }, ENDED],
      ["an app store purchase", { ...over, storeProvider: "apple" }, ENDED],
      ["no payment provider", { ...over, aluntaSubscriptionId: null }, ENDED],
      ["a member", over, { ...ENDED, role: "member" }],
      ["a blocked user", over, { ...ENDED, user: { banned: true } }],
      ["a flagged user", over, { ...ENDED, user: { isFlagged: true } }],
      ["a demo user", over, { ...ENDED, user: { isDemo: true } }],
      [
        "an unverified user",
        over,
        { ...ENDED, user: { emailVerified: false } },
      ],
      ["a test workspace", over, { ...ENDED, org: { isTestAccount: true } }],
      [
        "a test address",
        over,
        { ...ENDED, user: { email: `test+${randomUUID()}@kunde-post.dk` } },
      ],
      [
        "a user who turned the emails off",
        over,
        { ...ENDED, prefs: { dripEmails: false } },
      ],
    ])("no mail: %s", async (_name, sub, opts) => {
      await addAccount(sub, opts);
      expect((await run()).itemsFailed).toBe(0);
      expect(h.sends).toEqual([]);
    });

    it("no mail when the customer has a plan in another workspace", async () => {
      const account = await addAccount(over, ENDED);
      const team = await addAccount({ planTier: "team" }, { alunta: null });
      await db.insert(members).values({
        id: `member-${randomUUID()}`,
        organizationId: team.orgId,
        userId: account.id,
        role: "member",
        createdAt: day(-5),
      } as never);
      await run();
      expect(h.sends).toEqual([]);
    });

    describe("TimeWren (Stripe)", () => {
      const end = day(-1);
      const stripeSub: Sub = {
        ...running,
        status: "free",
        planTier: "free",
        cancelAtPeriodEnd: false,
        aluntaSubscriptionId: null,
        stripeSubscriptionId: "sub_test",
        currentPeriodEnd: end,
        updatedAt: new Date(end.getTime() + 60_000),
      };
      const user = { brand: "timewren", locale: "en" };
      beforeEach(() => {
        vi.stubEnv("MULTIBRAND_ENABLED", "1");
        vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
        vi.stubEnv("TIMEWREN_STRIPE_ENABLED", "1");
        vi.stubEnv("STRIPE_SECRET_KEY", "test-billing");
      });

      it("uses the date on the row and the TimeWren name", async () => {
        const account = await addAccount(stripeSub, { user });
        const soon = await addAccount(
          {
            ...stripeSub,
            status: "active",
            planTier: "solo",
            cancelAtPeriodEnd: true,
            stripeSubscriptionId: "sub_test_2",
            currentPeriodEnd: day(6.5),
          },
          { user },
        );
        await run();
        expect(h.aluntaCalls).toBe(0);
        expect(mailsTo(account).map((mail) => mail.subject)).toEqual([
          "Your TimeWren subscription has ended",
        ]);
        expect(mailsTo(soon)[0].subject).toMatch(
          /^Your TimeWren subscription ends on /,
        );
        expect(h.sends.map((mail) => mail.html).join()).not.toMatch(
          /TimeTrack|timetrack\.dk/,
        );
      });

      it("no mail when Stripe stopped the plan before the period ended", async () => {
        await addAccount(
          { ...stripeSub, updatedAt: new Date(end.getTime() - DAY) },
          { user },
        );
        await run();
        expect(h.sends).toEqual([]);
      });
    });
  },
);
