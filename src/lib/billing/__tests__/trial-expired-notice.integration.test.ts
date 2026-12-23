/**
 * INTEGRATION: mailen når prøven udløber og kontoen falder til Gratis (#1290).
 * trial-expire nedgraderer rækken og sætter beskeden i kø i
 * email_delivery_logs (status "pending") i samme transaktion. Køen sendes med
 * den rigtige mailafsender (kun Resend er falsk), til organisationens aktuelle
 * ejer, og leveringsloggen, som dedupe og genforsøg læser, er den, koden selv
 * skriver.
 *
 * Kører kun med TEST_DATABASE_URL sat (se account-deletion.test.ts).
 */
import { and, eq } from "drizzle-orm";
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
import type { CronFailure } from "@/lib/utils/sentry";
import { connectTestDb, testPostgres } from "@/test/test-db";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  sent: [] as Array<{ to: string; subject: string; text: string }>,
  /** Nøglen ved hvert kald, også de afviste. */
  keys: [] as Array<string | undefined>,
  /** Resend svarer med 503: mailen er ikke sendt. */
  resendDown: false,
  /** Så mange kald får intet svar (timeout): udfaldet er ukendt. */
  resendSilent: 0,
  mailAvailable: true,
  /** Kører midt i køens opslag (før kundetællingen). */
  duringLookup: undefined as (() => Promise<void>) | undefined,
  /** Kører i mailfunktionens sidste opslag, lige før transporten. */
  duringSuppressionCheck: undefined as (() => Promise<void>) | undefined,
  /** Kører i Resend-kaldet, før svaret. */
  duringSend: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const real = h.db as Record<string | symbol, unknown>;
        if (prop === "query") {
          const query = real.query as {
            sentEmails: { findFirst: (...args: unknown[]) => unknown };
          };
          return {
            ...query,
            sentEmails: {
              findFirst: async (...args: unknown[]) => {
                await h.duringSuppressionCheck?.();
                return query.sentEmails.findFirst(...args);
              },
            },
          };
        }
        const value = real[prop];
        return typeof value === "function" ? value.bind(real) : value;
      },
    },
  ),
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging:
    (_name: string, handler: (req: Request) => Promise<unknown>) =>
    async (req: Request) =>
      handler(req),
}));
vi.mock("@/lib/email/transport", () => ({
  isMailAvailable: () => h.mailAvailable,
  getMailTransport: () => "resend",
}));
vi.mock("@/lib/billing/plan-limits", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/billing/plan-limits")>();
  return {
    ...real,
    countActiveClients: async (
      ...args: Parameters<typeof real.countActiveClients>
    ) => {
      await h.duringLookup?.();
      return real.countActiveClients(...args);
    },
  };
});
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@example.com",
  resend: {
    emails: {
      send: vi.fn(
        async (
          args: { to: string; subject: string; text: string },
          opts?: { idempotencyKey?: string },
        ) => {
          h.keys.push(opts?.idempotencyKey);
          await h.duringSend?.();
          if (h.resendSilent > 0) {
            h.resendSilent--;
            return {
              data: null,
              error: { name: "application_error", statusCode: null },
            };
          }
          if (h.resendDown) {
            return {
              data: null,
              error: { name: "internal_server_error", statusCode: 503 },
            };
          }
          h.sent.push(args);
          return { data: { id: `re_${h.sent.length}` }, error: null };
        },
      ),
    },
  },
}));

import { GET as trialExpireGET } from "@/app/api/cron/trial-expire/route";
import {
  deliverTrialExpiredNotices,
  queueTrialExpiredNotice,
} from "@/lib/billing/trial-expired-notice";
import * as schema from "@/lib/db/schema";
import {
  clients,
  emailDeliveryLogs,
  members,
  organizations,
  sentEmails,
  subscriptions,
  users,
} from "@/lib/db/schema";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
// .test addresses are intentionally excluded from delivery by the test-account guard.
const SUBJECT = "Din prøveperiode er slut, og kontoen er nu på Gratis";

describe.skipIf(!TEST_DATABASE_URL)(
  "trial-expired notice (integration)",
  () => {
    const scratch = `trial_expired_notice_it_${Date.now()}`;
    const admin = testPostgres({ max: 1 });
    const client = testPostgres({
      max: 1,
      connection: { search_path: scratch },
    });
    const db = drizzle(client, { schema });
    h.db = db;

    const runCron = async () =>
      (await trialExpireGET(
        new Request("http://test/api/cron"),
      )) as unknown as {
        metadata: {
          downgradedToFree: string[];
          mail_sent: number;
          mail_retry: number;
          mail_given_up: number;
        };
      };
    const logs = () =>
      db
        .select()
        .from(emailDeliveryLogs)
        .where(eq(emailDeliveryLogs.templateType, "trial_expired"));

    beforeAll(async () => {
      await connectTestDb(admin, client);
      await admin.unsafe(`CREATE SCHEMA ${scratch}`);
      for (const table of [
        "subscriptions",
        "organizations",
        "members",
        "user",
        "clients",
        "email_delivery_logs",
        "sent_emails",
      ]) {
        await admin.unsafe(
          `CREATE TABLE ${scratch}."${table}" (LIKE public."${table}" INCLUDING ALL)`,
        );
      }
    });

    beforeEach(async () => {
      for (const t of [
        subscriptions,
        members,
        clients,
        emailDeliveryLogs,
        sentEmails,
        organizations,
        users,
      ]) {
        await db.delete(t);
      }
      h.sent = [];
      h.keys = [];
      h.resendDown = false;
      h.resendSilent = 0;
      h.mailAvailable = true;
      h.duringLookup = undefined;
      h.duringSuppressionCheck = undefined;
      h.duringSend = undefined;
      vi.useRealTimers();
    });

    afterAll(async () => {
      await admin.unsafe(`DROP SCHEMA ${scratch} CASCADE`);
      await client.end();
      await admin.end();
    });

    /**
     * Team på fem: ejer, en admin, der kom til sidst, og tre medlemmer. Gratis
     * giver tre pladser: ejer, admin og det ældste medlem. De to nyeste
     * medlemmer er sat på pause, uanset at admin'en er nyere end dem.
     */
    async function seedTeam(
      opts: { isTestOrg?: boolean; isTrial?: boolean } = {},
    ) {
      await db.insert(organizations).values({
        id: "org-1",
        name: "Team",
        slug: `team-${scratch}`,
        isTestAccount: opts.isTestOrg ?? false,
      });
      const people = [
        { id: "u-owner", name: "Olga Ejer", role: "owner", joined: 30 },
        { id: "u-m1", name: "Mads Først", role: "member", joined: 20 },
        { id: "u-m2", name: "Nora Næst", role: "member", joined: 10 },
        { id: "u-m3", name: "", role: "member", joined: 5 },
        { id: "u-admin", name: "Ada Admin", role: "admin", joined: 1 },
      ];
      for (const p of people) {
        await db.insert(users).values({
          id: p.id,
          email: `${p.id}@kunde.example.dk`,
          name: p.name,
        });
        await db.insert(members).values({
          id: `m-${p.id}`,
          organizationId: "org-1",
          userId: p.id,
          role: p.role,
          createdAt: daysAgo(p.joined),
        });
      }
      // Fire aktive kunder i orgen og en arkiveret.
      for (let i = 0; i < 4; i++) {
        await db.insert(clients).values({
          name: `Kunde ${i}`,
          userId: "u-owner",
          organizationId: "org-1",
        });
      }
      await db.insert(clients).values({
        name: "Arkiveret",
        userId: "u-owner",
        organizationId: "org-1",
        isArchived: true,
      });
      const [sub] = await db
        .insert(subscriptions)
        .values({
          userId: "u-owner",
          organizationId: "org-1",
          billingCycle: "monthly",
          status: "trialing",
          planTier: "team",
          isTrial: opts.isTrial ?? true,
          trialEndsAt: daysAgo(1),
        })
        .returning({ id: subscriptions.id, userId: subscriptions.userId });
      return sub;
    }

    it("nedgraderer, mailer ejeren og skriver leveringen, og en ny kørsel mailer ikke igen", async () => {
      const sub = await seedTeam();

      const first = await runCron();

      const row = await db.query.subscriptions.findFirst({
        where: eq(subscriptions.id, sub.id),
      });
      expect(row?.status).toBe("free");
      expect(first.metadata.mail_sent).toBe(1);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0].to).toBe("u-owner@kunde.example.dk");
      expect(h.sent[0].subject).toBe(SUBJECT);
      expect(h.sent[0].text).toContain(
        "/dashboard/settings/subscription?org=org-1",
      );
      // Navnløst medlem vises med sin mail; de to pausede står i mailen.
      expect(h.sent[0].text).toContain("2 brugere er sat på pause");
      expect(h.sent[0].text).toContain("Nora Næst");
      expect(h.sent[0].text).toContain("u-m3@kunde.example.dk");
      expect(h.sent[0].text).not.toContain("Mads Først");
      expect(h.sent[0].text).toContain("Kontoen har 4 aktive kunder.");

      // Leveringsloggen er den, afsenderen selv skrev.
      const written = await logs();
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        status: "sent",
        to: "u-owner@kunde.example.dk",
        subject: SUBJECT,
        userId: "u-owner",
        messageId: "re_1",
        metadata: { subscriptionId: sub.id },
      });

      const second = await runCron();
      expect(second.metadata.mail_sent).toBe(0);
      expect(h.sent).toHaveLength(1);
      expect(await logs()).toHaveLength(1);
    });

    it("en mail, Resend ikke tog imod, sendes ved næste kørsel", async () => {
      const sub = await seedTeam();
      h.resendDown = true;

      const first = await runCron();

      expect(first.metadata.downgradedToFree).toEqual([sub.id]);
      expect(first.metadata.mail_retry).toBe(1);
      expect(h.sent).toEqual([]);
      expect((await logs()).map((l) => l.status)).toEqual(["pending"]);

      h.resendDown = false;
      const second = await runCron();

      // Rækken er allerede på Gratis, men mailen kommer alligevel.
      expect(second.metadata.downgradedToFree).toEqual([]);
      expect(second.metadata.mail_sent).toBe(1);
      expect(h.sent.map((s) => s.to)).toEqual(["u-owner@kunde.example.dk"]);
      expect((await logs()).map((l) => l.status)).toEqual(["sent"]);
    });

    it("giver op efter syv dage og markerer beskeden som fejlet", async () => {
      const sub = await seedTeam();
      await queueTrialExpiredNotice(db, sub);
      await db.update(emailDeliveryLogs).set({ createdAt: daysAgo(8) });

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, expired: 1 });
      expect(h.sent).toEqual([]);
      expect((await logs()).map((l) => l.status)).toEqual(["failed"]);
    });

    it("mailer organisationens aktuelle ejer efter en ejeroverdragelse", async () => {
      const sub = await seedTeam();
      // Olga overdrager til Mads og forlader organisationen. Rækken peger
      // stadig på Olga (transferOwnership ændrer kun medlemsrollerne).
      await db
        .update(members)
        .set({ role: "owner" })
        .where(eq(members.userId, "u-m1"));
      await db.delete(members).where(eq(members.userId, "u-owner"));

      await runCron();

      expect(h.sent.map((s) => s.to)).toEqual(["u-m1@kunde.example.dk"]);
      expect(h.sent[0].text).toContain("Mads Først");
      const [log] = await logs();
      expect(log).toMatchObject({
        status: "sent",
        userId: "u-m1",
        metadata: { subscriptionId: sub.id },
      });
    });

    it("ingen prøve-mail, når tidsbegrænset manuel adgang udløber", async () => {
      const sub = await seedTeam({ isTrial: false });

      const res = await runCron();

      expect(res.metadata.downgradedToFree).toEqual([sub.id]);
      expect(h.sent).toEqual([]);
      expect(await logs()).toEqual([]);
    });

    it("sætter kun én besked i kø for samme abonnement", async () => {
      const sub = await seedTeam();
      await queueTrialExpiredNotice(db, sub);
      await queueTrialExpiredNotice(db, sub);

      expect(await logs()).toHaveLength(1);
    });

    it("springer over, når mailen for abonnementet er sendt inden for 30 dage", async () => {
      const sub = await seedTeam();
      await db.insert(emailDeliveryLogs).values({
        to: "u-owner@kunde.example.dk",
        subject: "x",
        templateType: "trial_expired",
        status: "sent",
        userId: "u-owner",
        sentAt: daysAgo(2),
        metadata: { subscriptionId: sub.id },
      });

      await runCron();

      expect(h.sent).toEqual([]);
      const pending = await db
        .select()
        .from(emailDeliveryLogs)
        .where(eq(emailDeliveryLogs.status, "skipped"));
      expect(pending.map((p) => p.errorMessage)).toEqual([
        "skipped_already_sent",
      ]);
    });

    it("sender igen, når den gamle mail er ældre end 30 dage, en anden type eller et andet abonnement", async () => {
      const sub = await seedTeam();
      await db.insert(emailDeliveryLogs).values([
        {
          to: "u-owner@kunde.example.dk",
          subject: "x",
          templateType: "trial_expired",
          status: "sent",
          userId: "u-owner",
          sentAt: daysAgo(40),
          metadata: { subscriptionId: sub.id },
        },
        {
          to: "u-owner@kunde.example.dk",
          subject: "x",
          templateType: "trial_reminder_1d",
          status: "sent",
          userId: "u-owner",
          sentAt: daysAgo(1),
          metadata: { subscriptionId: sub.id },
        },
        {
          to: "u-owner@kunde.example.dk",
          subject: "x",
          templateType: "trial_expired",
          status: "sent",
          userId: "u-owner",
          sentAt: daysAgo(1),
          metadata: { subscriptionId: "00000000-0000-0000-0000-000000000000" },
        },
      ]);

      await runCron();

      expect(h.sent).toHaveLength(1);
    });

    it("en solo-konto har ingen pausede brugere og tæller sine egne kunder", async () => {
      await db
        .insert(users)
        .values({ id: "u-solo", email: "solo@kunde.example.dk", name: "Sol" });
      await db.insert(clients).values([
        { name: "A", userId: "u-solo" },
        { name: "B", userId: "u-solo" },
      ]);
      await db.insert(subscriptions).values({
        userId: "u-solo",
        billingCycle: "monthly",
        status: "trialing",
        trialEndsAt: daysAgo(1),
      });

      await runCron();

      expect(h.sent).toHaveLength(1);
      expect(h.sent[0].to).toBe("solo@kunde.example.dk");
      expect(h.sent[0].text).not.toContain("sat på pause");
      expect(h.sent[0].text).not.toContain("aktive kunder. De bliver");
    });

    it("mailer ikke test-organisationer og demokonti, og prøver dem ikke igen", async () => {
      await seedTeam({ isTestOrg: true });
      await runCron();
      expect(h.sent).toEqual([]);
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["skipped", "skipped_no_recipient"],
      ]);

      await db.delete(emailDeliveryLogs);
      await db.delete(subscriptions);
      await db.update(organizations).set({ isTestAccount: false });
      await db
        .update(users)
        .set({ isDemo: true })
        .where(eq(users.id, "u-owner"));
      await db.insert(subscriptions).values({
        userId: "u-owner",
        organizationId: "org-1",
        billingCycle: "monthly",
        status: "trialing",
        trialEndsAt: daysAgo(1),
      });
      await runCron();
      expect(h.sent).toEqual([]);
      const [demo] = await db
        .select()
        .from(emailDeliveryLogs)
        .where(
          and(
            eq(emailDeliveryLogs.templateType, "trial_expired"),
            eq(emailDeliveryLogs.status, "skipped"),
          ),
        );
      expect(demo?.errorMessage).toBe("skipped_demo");
    });

    /** Rækken efter nedgraderingen, med beskeden i kø (som trial-expire). */
    async function seedQueuedFree() {
      const sub = await seedTeam();
      await db
        .update(subscriptions)
        .set({ status: "free", planTier: "free", isTrial: false })
        .where(eq(subscriptions.id, sub.id));
      await queueTrialExpiredNotice(db, sub);
      const [queued] = await logs();
      return { sub, queued };
    }

    // Fejllisten er det, trial-expire alarmerer på: uden linjen går en tabt
    // mail til ejeren stille hen.
    it.each([
      ["Resend afviser mailen", () => (h.resendDown = true)],
      ["udfaldet er ukendt", () => (h.resendSilent = 2)],
    ])("melder rækken som fejlet, når %s", async (_name, arrange) => {
      const { sub } = await seedQueuedFree();
      arrange();
      const failures: CronFailure[] = [];

      await deliverTrialExpiredNotices(new Date(), failures);

      expect(failures.map((f) => f.id)).toEqual([sub.id]);
    });

    it.each([
      ["er for gammel", { createdAt: daysAgo(8) }],
      [
        "døde efter transporten",
        { status: "sending", sentAt: new Date(Date.now() - 60 * 60_000) },
      ],
    ])("melder rækken som opgivet, når den %s", async (_name, set) => {
      const { queued } = await seedQueuedFree();
      await db
        .update(emailDeliveryLogs)
        .set(set)
        .where(eq(emailDeliveryLogs.id, queued.id));
      const failures: CronFailure[] = [];

      await deliverTrialExpiredNotices(new Date(), failures);

      expect(failures).toEqual([
        { id: queued.id, error: "trial_expired blev opgivet" },
      ]);
    });

    it("sender ikke Gratis-beskeden, når ejeren har købt en plan, før køen sendes", async () => {
      const { sub } = await seedQueuedFree();
      // Ejeren køber Team, inden natkørslen sender beskeden.
      await db
        .update(subscriptions)
        .set({ status: "active", planTier: "team" })
        .where(eq(subscriptions.id, sub.id));

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, skipped: 1 });
      expect(h.sent).toEqual([]);
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["skipped", "skipped_not_free"],
      ]);
    });

    it("sender ingen organisationsdata, når organisationen ingen ejer har", async () => {
      await seedTeam();
      // Olga forlader organisationen uden at overdrage; rækken peger stadig
      // på hende.
      await db.delete(members).where(eq(members.userId, "u-owner"));

      await runCron();

      expect(h.sent).toEqual([]);
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["skipped", "skipped_no_recipient"],
      ]);
    });

    it("tager en række igen, som en død kørsel efterlod før transporten, med en ny nøgle", async () => {
      const { queued } = await seedQueuedFree();
      // En kørsel tog rækken for en time siden og døde under opslagene.
      const claimedAt = new Date(Date.now() - 60 * 60 * 1000);
      await db
        .update(emailDeliveryLogs)
        .set({ status: "preparing", sentAt: claimedAt })
        .where(eq(emailDeliveryLogs.id, queued.id));

      const res = await deliverTrialExpiredNotices();

      expect(res.sent).toBe(1);
      const [log] = await logs();
      expect(log.status).toBe("sent");
      expect(log.sentAt.getTime()).toBeGreaterThan(claimedAt.getTime());
      expect(h.keys).toEqual([
        `trial-expired/${queued.id}/${log.sentAt.getTime()}`,
      ]);
    });

    it("rører ikke en række, en anden kørsel arbejder på lige nu", async () => {
      const { queued } = await seedQueuedFree();
      const claimedAt = new Date(Date.now() - 60 * 1000);
      await db
        .update(emailDeliveryLogs)
        .set({ status: "preparing", sentAt: claimedAt })
        .where(eq(emailDeliveryLogs.id, queued.id));

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, failed: 0, expired: 0 });
      expect(h.keys).toEqual([]);
      const [log] = await logs();
      expect(log.status).toBe("preparing");
      expect(log.sentAt.getTime()).toBe(claimedAt.getTime());
    });

    it("opgiver en række, der døde efter transporten, og sender aldrig igen", async () => {
      const { sub, queued } = await seedQueuedFree();
      await db
        .update(emailDeliveryLogs)
        .set({ status: "sending", sentAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(emailDeliveryLogs.id, queued.id));

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, expired: 1 });
      expect(h.keys).toEqual([]);
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["failed", "delivery outcome unknown"],
      ]);

      // Den kan være afleveret, så en ny besked for abonnementet springes over.
      await queueTrialExpiredNotice(db, sub);
      await deliverTrialExpiredNotices();
      expect(h.keys).toEqual([]);
      const skipped = (await logs()).find((l) => l.status === "skipped");
      expect(skipped?.errorMessage).toBe("skipped_already_sent");
    });

    it("et nyt forsøg efter en afvisning får sin egen idempotensnøgle", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const t1 = new Date("2026-11-20T02:00:00.000Z");
      const t2 = new Date("2026-11-21T02:00:00.000Z");
      vi.setSystemTime(t1);
      await seedTeam();
      h.resendDown = true;
      await runCron();
      vi.setSystemTime(t2);
      h.resendDown = false;
      await runCron();

      const [log] = await logs();
      expect(log.status).toBe("sent");
      expect(h.keys).toEqual([
        `trial-expired/${log.id}/${t1.getTime()}`,
        `trial-expired/${log.id}/${t2.getTime()}`,
      ]);
    });

    it("prøver med samme nøgle, når Resend ikke svarer, og sender én mail", async () => {
      await seedTeam();
      h.resendSilent = 1;

      const res = await runCron();

      expect(res.metadata.mail_sent).toBe(1);
      expect(h.sent).toHaveLength(1);
      expect(h.keys).toHaveLength(2);
      expect(h.keys[1]).toBe(h.keys[0]);
    });

    it("sender ikke igen, når udfaldet er ukendt", async () => {
      await seedTeam();
      h.resendSilent = 2;

      const first = await runCron();

      expect(first.metadata).toMatchObject({ mail_sent: 0, mail_given_up: 1 });
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["failed", "delivery outcome unknown"],
      ]);

      await runCron();
      expect(h.keys).toHaveLength(2);
    });

    it("springer over, når en anden række i organisationen bliver betalt under opslagene", async () => {
      await seedQueuedFree();
      h.duringLookup = async () => {
        await db.insert(subscriptions).values({
          userId: "u-m1",
          organizationId: "org-1",
          status: "active",
          planTier: "team",
          stripeSubscriptionId: "sub_paid",
          billingCycle: "monthly",
          trialEndsAt: daysAgo(2),
          createdAt: daysAgo(5),
        });
      };
      expect(await deliverTrialExpiredNotices()).toMatchObject({
        sent: 0,
        skipped: 1,
      });
      expect(h.keys).toEqual([]);
      expect((await logs())[0].errorMessage).toBe("skipped_not_free");
    });

    it("sender ikke Gratis-beskeden, når ejeren køber en plan under opslagene", async () => {
      const { sub } = await seedQueuedFree();
      h.duringLookup = async () => {
        await db
          .update(subscriptions)
          .set({ status: "active", planTier: "team" })
          .where(eq(subscriptions.id, sub.id));
      };

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, skipped: 1 });
      expect(h.keys).toEqual([]);
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["skipped", "skipped_not_free"],
      ]);
    });

    it("sender ikke til den gamle ejer, når ejerskabet skifter under opslagene, men til den nye ved næste kørsel", async () => {
      await seedQueuedFree();
      h.duringLookup = async () => {
        h.duringLookup = undefined;
        await db
          .update(members)
          .set({ role: "owner" })
          .where(eq(members.userId, "u-m1"));
        await db.delete(members).where(eq(members.userId, "u-owner"));
      };

      const first = await deliverTrialExpiredNotices();

      expect(first).toMatchObject({ sent: 0, failed: 1 });
      expect(h.keys).toEqual([]);
      expect((await logs()).map((l) => l.status)).toEqual(["pending"]);

      await deliverTrialExpiredNotices();
      expect(h.sent.map((s) => s.to)).toEqual(["u-m1@kunde.example.dk"]);
    });

    it("sender ikke, når en anden kørsel har taget rækken under opslagene", async () => {
      const { queued } = await seedQueuedFree();
      h.duringLookup = async () => {
        await db
          .update(emailDeliveryLogs)
          .set({ status: "sent" })
          .where(eq(emailDeliveryLogs.id, queued.id));
      };

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, skipped: 0, failed: 0 });
      expect(h.keys).toEqual([]);
      expect((await logs()).map((l) => l.status)).toEqual(["sent"]);
    });

    it("en fejlet afsendelse overskriver ikke en anden kørsels resultat", async () => {
      const { queued } = await seedQueuedFree();
      h.resendDown = true;
      // En overlappende kørsel har taget rækken med sit eget forsøg, mens
      // denne venter på Resend.
      const other = new Date(Date.now() - 1000);
      h.duringSend = async () => {
        await db
          .update(emailDeliveryLogs)
          .set({ status: "sending", sentAt: other })
          .where(eq(emailDeliveryLogs.id, queued.id));
      };

      await deliverTrialExpiredNotices();

      const [log] = await logs();
      expect(log.status).toBe("sending");
      expect(log.sentAt.getTime()).toBe(other.getTime());
    });

    it("sender ikke, når en anden besked for abonnementet sendes under opslagene", async () => {
      const { sub } = await seedQueuedFree();
      h.duringLookup = async () => {
        await db.insert(emailDeliveryLogs).values({
          to: "u-owner@kunde.example.dk",
          subject: "x",
          templateType: "trial_expired",
          status: "sending",
          userId: "u-owner",
          metadata: { subscriptionId: sub.id },
        });
      };

      await deliverTrialExpiredNotices();

      expect(h.keys).toEqual([]);
      const skipped = (await logs()).find((l) => l.status === "skipped");
      expect(skipped?.errorMessage).toBe("skipped_already_sent");
    });

    it("er ikke givet til transporten under mailfunktionens egne opslag, så en død kørsel dér prøves igen", async () => {
      await seedQueuedFree();
      const during: string[] = [];
      h.duringSuppressionCheck = async () => {
        during.push(...(await logs()).map((l) => l.status));
      };
      const atSend: string[] = [];
      h.duringSend = async () => {
        atSend.push(...(await logs()).map((l) => l.status));
      };

      await deliverTrialExpiredNotices();

      expect(during).toEqual(["preparing"]);
      expect(atSend).toEqual(["sending"]);
      expect(h.sent).toHaveLength(1);
    });

    it("sender ikke Gratis-beskeden, når ejeren køber en plan, mens mailen forberedes", async () => {
      const { sub } = await seedQueuedFree();
      h.duringSuppressionCheck = async () => {
        await db
          .update(subscriptions)
          .set({ status: "active", planTier: "team" })
          .where(eq(subscriptions.id, sub.id));
      };

      const res = await deliverTrialExpiredNotices();

      expect(res).toMatchObject({ sent: 0, skipped: 1 });
      expect(h.keys).toEqual([]);
      expect((await logs()).map((l) => [l.status, l.errorMessage])).toEqual([
        ["skipped", "skipped_not_free"],
      ]);
      // Mailen blev ikke sendt, så den står heller ikke som sendt.
      expect(await db.select().from(sentEmails)).toEqual([]);
    });

    it("sender ikke til den gamle ejer, når ejerskabet skifter, mens mailen forberedes", async () => {
      await seedQueuedFree();
      h.duringSuppressionCheck = async () => {
        h.duringSuppressionCheck = undefined;
        await db
          .update(members)
          .set({ role: "owner" })
          .where(eq(members.userId, "u-m1"));
        await db.delete(members).where(eq(members.userId, "u-owner"));
      };

      const first = await deliverTrialExpiredNotices();

      expect(first).toMatchObject({ sent: 0, failed: 1 });
      expect(h.keys).toEqual([]);
      expect((await logs()).map((l) => l.status)).toEqual(["pending"]);

      await deliverTrialExpiredNotices();
      expect(h.sent.map((s) => s.to)).toEqual(["u-m1@kunde.example.dk"]);
    });

    it("prøver igen, når mailtransporten midlertidigt mangler", async () => {
      await seedTeam();
      h.mailAvailable = false;

      const first = await runCron();

      expect(first.metadata.mail_retry).toBe(1);
      expect((await logs()).map((l) => l.status)).toEqual(["pending"]);

      h.mailAvailable = true;
      const second = await runCron();

      expect(second.metadata.mail_sent).toBe(1);
      expect(h.sent.map((s) => s.to)).toEqual(["u-owner@kunde.example.dk"]);
    });
  },
);
