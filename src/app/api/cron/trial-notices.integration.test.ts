/**
 * INTEGRATION: hvem får besked om, at prøven slutter, og hvornår? De to job,
 * der sender den (trial-reminder og drip-emails), køres kl. 9 hver dag i
 * simuleret tid med de rigtige afsendere, sent_emails og en falsk mailtransport.
 * Ingen gruppe må stå uden besked, og ingen må få to om samme udløb samme dag.
 *
 * TimeWren-prøver hos Stripe varsles af webhooken (trial_will_end, testet i
 * timewren-stripe-webhook.test.ts), butikskøb af butikken og opsagte prøver
 * af kvitteringen. De skal intet få her.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  mails: [] as { to: string; subject: string; from: string }[],
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/resend", async (original) => ({
  ...(await original<typeof import("@/lib/resend")>()),
  resend: {
    emails: {
      send: async (mail: (typeof h.mails)[number]) => {
        h.mails.push(mail);
        return { data: { id: randomUUID() }, error: null, headers: null };
      },
    },
  },
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Kl. 9 i København, uden sommertidsskift i perioden.
const START = Date.parse("2027-01-11T08:00:00Z");
const at = (day: number, hours = 0) =>
  new Date(START + day * DAY + hours * HOUR);
const ABOUT_TRIAL_END = [
  "trial_reminder_7d",
  "trial_reminder_1d",
  "drip_upgrade_reminder",
];
const ORDINARY = [
  [1, "trial_reminder_7d"],
  [7, "trial_reminder_1d"],
];

type Sub = Partial<typeof schema.subscriptions.$inferInsert>;
/** Prøven slutter på dag 8 kl. 12, medmindre andet står i `sub`. */
const CASES: {
  id: string;
  signupDaysAgo?: number;
  lastSeenDaysAgo?: number;
  brand?: "timewren";
  optedOut?: boolean;
  sub?: Sub;
  /** Flyttes efter kørslen på `day`. */
  move?: { day: number; to: Date };
  expected: (string | number)[][];
}[] = [
  { id: "30-dages-proeve", expected: ORDINARY },
  { id: "60-dages-proeve", signupDaysAgo: 52, expected: ORDINARY },
  {
    id: "inaktiv",
    signupDaysAgo: 52,
    lastSeenDaysAgo: 50,
    expected: ORDINARY,
  },
  { id: "afmeldt-onboarding", optedOut: true, expected: ORDINARY },
  { id: "timewren-uden-stripe", brand: "timewren", expected: ORDINARY },
  {
    id: "timetrack-gammelt-stripe-id",
    sub: { stripeSubscriptionId: "sub_gammel" },
    expected: ORDINARY,
  },
  {
    id: "forlaenget",
    move: { day: 4, to: at(15, 3) },
    expected: [
      [1, "trial_reminder_7d"],
      [14, "trial_reminder_1d"],
    ],
  },
  {
    id: "afkortet-til-samme-dag",
    sub: { trialEndsAt: at(20) },
    move: { day: 4, to: at(5, 2) },
    expected: [[5, "trial_reminder_1d"]],
  },
  {
    id: "alunta",
    sub: { aluntaSubscriptionId: "alunta-1" },
    expected: [[3, "drip_upgrade_reminder"]],
  },
  {
    id: "alunta-active-i-proeven",
    sub: { aluntaSubscriptionId: "alunta-2", status: "active" },
    expected: [[3, "drip_upgrade_reminder"]],
  },
  {
    id: "alunta-opsagt",
    sub: { aluntaSubscriptionId: "alunta-3", cancelAtPeriodEnd: true },
    expected: [],
  },
  {
    // Fra 0.46.1 står en opsagt kunde som active til slutdatoen.
    id: "alunta-opsagt-active",
    sub: {
      aluntaSubscriptionId: "alunta-4",
      status: "active",
      cancelAtPeriodEnd: true,
      canceledAt: at(-1),
      currentPeriodEnd: at(8, 3),
    },
    expected: [],
  },
  {
    // Betalende, opsagt og uden prøve: ingen besked om en prøve.
    id: "alunta-opsagt-efter-proeven",
    sub: {
      aluntaSubscriptionId: "alunta-5",
      status: "active",
      isTrial: false,
      cancelAtPeriodEnd: true,
      canceledAt: at(-1),
      currentPeriodEnd: at(8, 3),
    },
    expected: [],
  },
  {
    id: "timewren-stripe",
    brand: "timewren",
    sub: { stripeSubscriptionId: "sub_tw" },
    expected: [],
  },
  {
    id: "koeb-i-appen",
    sub: { storeProvider: "apple", storeStatus: "active" },
    expected: [],
  },
];

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "besked om, at prøven slutter",
  () => {
    const database = isolatedTestDatabase();
    const pg = testPostgres({ database: database.name, max: 4 });
    const db = drizzle(pg, { schema });
    h.db = db;

    beforeAll(async () => {
      await database.create();
      vi.useFakeTimers({ toFake: ["Date"], now: at(0) });
      for (const [key, value] of Object.entries({
        ALUNTA_API_KEY: "cloud-key",
        STRIPE_SECRET_KEY: "stripe-test-placeholder",
        MULTIBRAND_ENABLED: "1",
        TIMEWREN_APP_ENABLED: "1",
        RESEND_API_KEY: "re_test",
        NEXT_PUBLIC_APP_URL: "https://app.example.com",
      }))
        vi.stubEnv(key, value);
      vi.stubEnv("WIN_BACK_EMAILS_FROM", undefined);

      for (const c of CASES) {
        const createdAt = at(-(c.signupDaysAgo ?? 22));
        await db.insert(schema.users).values({
          id: c.id,
          name: "Kim",
          email: `${c.id}@kunde-post.dk`,
          emailVerified: true,
          brand: c.brand ?? "timetrack",
          createdAt,
        });
        await db.insert(schema.organizations).values({
          id: `org-${c.id}`,
          name: "Org",
          slug: c.id,
          brand: c.brand ?? "timetrack",
        });
        await db.insert(schema.members).values({
          id: `m-${c.id}`,
          organizationId: `org-${c.id}`,
          userId: c.id,
          role: "owner",
          createdAt,
        });
        await db.insert(schema.sessions).values({
          id: randomUUID(),
          userId: c.id,
          token: randomUUID(),
          expiresAt: at(90),
          createdAt: at(-(c.lastSeenDaysAgo ?? 1)),
        });
        if (c.optedOut)
          await db
            .insert(schema.emailPreferences)
            .values({ userId: c.id, dripEmails: false });
        await db.insert(schema.subscriptions).values({
          userId: c.id,
          organizationId: `org-${c.id}`,
          billingCycle: "monthly",
          status: "trialing",
          isTrial: true,
          trialEndsAt: at(8, 3),
          ...c.sub,
        });
      }
      const { GET: reminder } = await import("./trial-reminder/route");
      const { GET: drip } = await import("./drip-emails/route");
      for (let day = 0; day <= 15; day++) {
        vi.setSystemTime(at(day));
        for (const GET of [reminder, drip])
          await (GET as unknown as (r: Request) => Promise<unknown>)(
            new Request("http://localhost/api/cron"),
          );
        for (const { id, move } of CASES)
          if (move?.day === day)
            await db
              .update(schema.subscriptions)
              .set({ trialEndsAt: move.to })
              .where(eq(schema.subscriptions.userId, id));
      }
    }, 120_000);
    afterAll(async () => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await pg.end();
      await database.drop();
    });

    it.each(CASES)("$id", async ({ id, brand, expected }) => {
      const rows = (
        await db.query.sentEmails.findMany({
          where: eq(schema.sentEmails.userId, id),
        })
      )
        .filter(({ emailType }) => ABOUT_TRIAL_END.includes(emailType))
        .map(({ emailType, sentAt }) => [
          Math.round((sentAt.getTime() - START) / DAY),
          emailType,
        ])
        .sort(([a], [b]) => Number(a) - Number(b));
      expect(rows).toEqual(expected);
      expect(new Set(rows.map(([day]) => day)).size).toBe(rows.length);
      if (expected.length > 0) {
        const mails = h.mails.filter(({ to }) => to === `${id}@kunde-post.dk`);
        expect(mails.length).toBeGreaterThanOrEqual(expected.length);
        for (const { from } of mails)
          expect(/timewren/i.test(from)).toBe(brand === "timewren");
      }
    });
  },
);
