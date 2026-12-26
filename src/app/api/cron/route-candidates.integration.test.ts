/**
 * INTEGRATION: udvælgelsen i src/lib/cron/candidates.ts må aldrig koste en
 * bruger en mail. Hvert job køres to gange på den samme befolkning, med og
 * uden udvælgelsen, og skal sende præcis det samme til de samme. Selve
 * afsendelsen er stubbet.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`).
 */
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as schema from "@/lib/db/schema";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  everyone: false,
  sent: [] as string[],
  queries: 0,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));
vi.mock("@/lib/telemetry/activation", () => ({ recordActivation: vi.fn() }));
vi.mock("@/lib/notifications/webhook-secrets", () => ({
  decryptChannelWebhooks: (channels: unknown) => channels,
}));
vi.mock("@/lib/cron/candidates", async (original) => {
  const real = await original<Record<string, (...a: unknown[]) => unknown>>();
  return Object.fromEntries(
    Object.entries(real).map(([name, pick]) => [
      name,
      (...args: unknown[]) =>
        h.everyone ? { has: () => true } : pick(...args),
    ]),
  );
});

/** Alle send-funktioner i modulet skriver, hvad de blev bedt om. */
const recorder = vi.hoisted(
  () => async (original: () => Promise<Record<string, unknown>>) =>
    Object.fromEntries(
      Object.entries(await original()).map(([name, value]) => [
        name,
        /^send[A-Z]|^remindUnverified/.test(name)
          ? async (...args: unknown[]) => {
              // Tidsstempler på beskeden er kørslens, ikke brugerens.
              h.sent.push(
                `${name} ${JSON.stringify(args).replace(/"timestamp":"[^"]*"/g, "")}`,
              );
              return true;
            }
          : value,
      ]),
    ),
);
vi.mock("@/lib/email/drip", (o) => recorder(o as never));
vi.mock("@/lib/email/engagement", (o) => recorder(o as never));
vi.mock("@/lib/email/reports", (o) => recorder(o as never));
vi.mock("@/lib/email/signup-welcome", (o) => recorder(o as never));
vi.mock("@/lib/email/verification-reminder", (o) => recorder(o as never));
vi.mock("@/lib/integrations/notifications", (o) => recorder(o as never));
vi.mock("@/lib/notifications/discord", (o) => recorder(o as never));
vi.mock("@/lib/notifications", (o) => recorder(o as never));

// Fredag den 1. januar 2027 kl. 9.05 i København: den daglige drip-kørsel,
// dagen for den ugentlige påmindelse og den 1. i måneden.
const NOW = new Date("2027-01-01T08:05:00Z");
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

/** Fast tilfældighed, så en fejl kan genskabes. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DRIPS = [
  "drip_day_two",
  "drip_win_back_60",
  "drip_win_back_30",
  "drip_upgrade_reminder",
  "drip_no_time_48h",
  "drip_time_no_invoice",
  "drip_client_no_klippekort",
  "drip_klippekort_tips",
  "drip_first_week_stats",
  "drip_ai_features",
  "drip_extension_tips",
  "drip_need_help",
  "drip_getting_started",
];
const AGES = [
  0, 1, 2, 3, 6, 8, 13, 14, 15, 20, 28, 29, 30, 31, 45, 60, 61, 120,
];
const USERS = 150;

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "udvælgelsen i mailjobbene",
  () => {
    const database = isolatedTestDatabase();
    const pg = testPostgres({ database: database.name, max: 4 });
    const db = drizzle(pg, {
      schema,
      logger: {
        logQuery: () => {
          h.queries++;
        },
      },
    });
    h.db = db;

    beforeAll(async () => {
      await database.create();
      const rnd = random(20261222);
      const chance = (p: number) => rnd() < p;
      const pick = <T>(list: readonly T[]) =>
        list[Math.floor(rnd() * list.length)];
      const rows = {
        users: [] as Record<string, unknown>[],
        organizations: [] as Record<string, unknown>[],
        members: [] as Record<string, unknown>[],
        emailPreferences: [] as Record<string, unknown>[],
        sessions: [] as Record<string, unknown>[],
        clients: [] as Record<string, unknown>[],
        projects: [] as Record<string, unknown>[],
        timeEntries: [] as Record<string, unknown>[],
        invoices: [] as Record<string, unknown>[],
        tasks: [] as Record<string, unknown>[],
        notificationChannels: [] as Record<string, unknown>[],
        sentEmails: [] as Record<string, unknown>[],
        subscriptions: [] as Record<string, unknown>[],
      };
      for (let i = 0; i < USERS; i++) {
        const id = `u${i}`;
        const age = pick([1, 2, 4, 8, 16, 25, 35, 45, 46, 47, 90, 400]);
        rows.users.push({
          id,
          name: `Bruger ${i}`,
          email: chance(0.05)
            ? `test+${i}@kunde-post.dk`
            : `${id}@kunde-post.dk`,
          emailVerified: !chance(0.1),
          signupReminders: chance(0.1) ? pick([0, 1]) : null,
          createdAt: daysAgo(age),
        });
        // Ingen organisation, egen, eller egen og en andens.
        const orgs: string[] = [];
        if (!chance(0.15)) {
          rows.organizations.push({
            id: `o${i}`,
            name: `Org ${i}`,
            slug: `o${i}`,
            isTestAccount: chance(0.05),
          });
          rows.members.push({
            id: `m${i}`,
            organizationId: `o${i}`,
            userId: id,
            role: "owner",
            createdAt: daysAgo(age),
          });
          orgs.push(`o${i}`);
        }
        if (i > 0 && chance(0.3) && rows.organizations.length > 1) {
          const other = rows.organizations[0].id as string;
          if (other !== `o${i}`) {
            rows.members.push({
              id: `x${i}`,
              organizationId: other,
              userId: id,
              role: pick(["member", "admin"]),
              createdAt: daysAgo(age + 1),
            });
            orgs.push(other);
          }
        }
        const org = () =>
          chance(0.1) ? null : (pick([...orgs, null]) ?? null);
        if (chance(0.7)) {
          rows.emailPreferences.push({
            userId: id,
            inactivityReminder: !chance(0.1),
            monthlyReport: !chance(0.1),
            weeklyReport: !chance(0.1),
            unbilledReminder: !chance(0.1),
            dripEmails: !chance(0.1),
            tipsAndTricks: chance(0.5),
            lastInactivityEmailSentAt: chance(0.1)
              ? daysAgo(pick([3, 10]))
              : null,
          });
        }
        for (let n = pick([0, 1, 2]); n > 0; n--) {
          rows.sessions.push({
            id: randomUUID(),
            userId: id,
            token: randomUUID(),
            expiresAt: NOW,
            createdAt: daysAgo(pick(AGES) + rnd()),
          });
        }
        const client = randomUUID();
        const clientOrg = org();
        rows.clients.push({
          id: client,
          userId: id,
          organizationId: clientOrg,
          name: `Kunde ${i}`,
          defaultBillable: !chance(0.2),
        });
        const project = randomUUID();
        rows.projects.push({
          id: project,
          userId: id,
          organizationId: clientOrg,
          clientId: client,
          name: `Projekt ${i}`,
          status: pick(["active", "active", "completed"]),
          endDate: chance(0.5)
            ? daysAgo(pick([-9, -7, -3, -1, 0, 1, 7, 40]))
            : null,
        });
        for (let n = pick([0, 0, 1, 4]); n > 0; n--) {
          const at = daysAgo(pick(AGES) + rnd());
          rows.timeEntries.push({
            userId: id,
            organizationId: org(),
            ...pick([{ clientId: client }, { projectId: project }, {}]),
            description: "Arbejde",
            hours: pick(["0", "0.1", "2.5", "4"]),
            billableRate: pick([null, "100", "500", "800"]),
            isBilled: pick([false, false, true, null]),
            isBillable: pick([true, true, false, null]),
            isPrepaid: pick([false, false, true]),
            approvalStatus: pick(["not_required", "approved", "pending"]),
            date: at,
            createdAt: at,
          });
        }
        if (chance(0.3)) {
          rows.invoices.push({
            userId: id,
            organizationId: clientOrg,
            clientId: client,
            invoiceNumber: `F-${i}`,
            amount: "500",
            status: pick(["paid", "sent"]),
            issueDate: daysAgo(pick(AGES)),
          });
        }
        for (let n = pick([0, 0, 1, 2]); n > 0; n--) {
          rows.tasks.push({
            userId: id,
            organizationId: org(),
            title: `Opgave ${i}`,
            status: pick(["backlog", "todo", "in_progress", "done", "open"]),
            deadline: chance(0.8)
              ? daysAgo(pick([-4, -3, -2, -1, 0, 1, 30]))
              : null,
            assignedToUserId: chance(0.3)
              ? `u${Math.floor(rnd() * (i + 1))}`
              : null,
            updatedAt: daysAgo(pick([0, 1, 2, 9])),
          });
        }
        if (chance(0.6)) {
          rows.notificationChannels.push({
            userId: id,
            channelType: "discord",
            discordWebhookUrl: `https://discord.invalid/${id}`,
            isEnabled: !chance(0.1),
            sendDailyDigest: !chance(0.2),
            sendOverdueAlerts: true,
            sendDeadlineReminders: true,
            sendWeeklyReview: true,
            sendUnbilledReminders: true,
          });
        }
        // Alt, det meste eller lidt af sekvensen er allerede sendt.
        const share = pick([0, 0.5, 0.9, 1, 1]);
        for (const emailType of DRIPS) {
          if (rnd() >= share) continue;
          rows.sentEmails.push({
            userId: id,
            emailType,
            recipientEmail: `${id}@kunde-post.dk`,
            sentAt: daysAgo(pick([1, 5, 90])),
          });
        }
        for (const emailType of [
          "weekly_summary",
          "monthly_summary",
          "inactivity",
          "unbilled_reminder",
        ]) {
          if (!chance(0.1)) continue;
          rows.sentEmails.push({
            userId: id,
            emailType,
            recipientEmail: `${id}@kunde-post.dk`,
            sentAt: daysAgo(pick([0.5, 8, 40])),
          });
        }
        if (chance(0.4)) {
          rows.subscriptions.push({
            userId: id,
            organizationId: orgs[0] ?? null,
            billingCycle: "monthly",
            status: "trialing",
            isTrial: chance(0.8),
            aluntaSubscriptionId: chance(0.5) ? `alunta-${i}` : null,
            trialEndsAt: daysAgo(
              pick([-10, -7, -6, -5, -4.5, -1, -0.5, 0.5, 3]),
            ),
          });
        }
      }
      // Én bruger pr. betingelse, som tilfældet sjældent rammer alene: gammel,
      // stille konto, der kun mangler én af de mails, alle kan få.
      const lone = (id: string, createdDays: number) =>
        rows.users.push({
          id,
          name: id,
          email: `${id}@kunde-post.dk`,
          emailVerified: true,
          signupReminders: null,
          createdAt: daysAgo(createdDays),
        });
      for (const missing of ["drip_win_back_60", "drip_win_back_30"]) {
        const id = `lone_${missing}`;
        lone(id, 400);
        rows.sessions.push({
          id: randomUUID(),
          userId: id,
          token: randomUUID(),
          expiresAt: NOW,
          createdAt: daysAgo(70),
        });
        for (const emailType of DRIPS) {
          if (emailType === missing) continue;
          rows.sentEmails.push({
            userId: id,
            emailType,
            recipientEmail: `${id}@kunde-post.dk`,
            sentAt: daysAgo(90),
          });
        }
      }
      // Aldersgrænsen for "har du brug for hjælp": under 45 dage.
      for (const age of [44, 45, 60]) {
        const id = `lone_age_${age}`;
        lone(id, age);
        rows.sessions.push({
          id: randomUUID(),
          userId: id,
          token: randomUUID(),
          expiresAt: NOW,
          createdAt: daysAgo(20),
        });
        rows.sentEmails.push({
          userId: id,
          emailType: "drip_no_time_48h",
          recipientEmail: `${id}@kunde-post.dk`,
          sentAt: daysAgo(30),
        });
      }
      // En kollega, der kun er tildelt opgaver, og en, der kun har et projekt.
      for (const id of ["lone_assignee", "lone_owner"]) {
        lone(id, 400);
        rows.notificationChannels.push({
          userId: id,
          channelType: "discord",
          discordWebhookUrl: `https://discord.invalid/${id}`,
          isEnabled: true,
          sendOverdueAlerts: true,
          sendDeadlineReminders: true,
        });
      }
      // Ufaktureret tid, med false og med NULL i flagene.
      for (const [n, flag] of [false, null, null].entries()) {
        const id = `lone_unbilled_${n}`;
        lone(id, 400);
        const clientId = randomUUID();
        rows.clients.push({ id: clientId, userId: id, name: "Kunde" });
        rows.timeEntries.push({
          userId: id,
          clientId,
          description: "Arbejde",
          hours: "2",
          billableRate: "800",
          isBilled: flag,
          isPrepaid: flag,
          isBillable: flag === null ? null : true,
          date: daysAgo(40),
          createdAt: daysAgo(40),
        });
      }
      rows.tasks.push({
        userId: "u0",
        assignedToUserId: "lone_assignee",
        title: "Tildelt",
        status: "todo",
        deadline: daysAgo(2),
      });
      rows.projects.push({
        userId: "lone_owner",
        name: "Slutter snart",
        status: "active",
        endDate: daysAgo(-7),
      });
      for (const [table, values] of Object.entries(rows)) {
        // biome-ignore lint/suspicious/noExplicitAny: rækkerne bygges løst pr. tabel
        await db.insert((schema as any)[table]).values(values);
      }
      vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    });
    afterAll(async () => {
      vi.useRealTimers();
      await pg.end();
      await database.drop();
    });

    async function run(
      GET: unknown,
      everyone: boolean,
    ): Promise<{ sent: string[]; queries: number; result: unknown }> {
      // inactivity-check gemmer, hvornår den sidst sendte.
      const before = await pg`
      SELECT user_id, last_inactivity_email_sent_at::text AS at
      FROM email_preferences`;
      h.everyone = everyone;
      h.sent = [];
      h.queries = 0;
      const result = await (GET as (r: Request) => Promise<unknown>)(
        new Request("http://localhost/api/cron"),
      );
      const out = { sent: h.sent.sort(), queries: h.queries, result };
      for (const { user_id, at } of before) {
        await pg`
        UPDATE email_preferences SET last_inactivity_email_sent_at = ${at}::timestamp
        WHERE user_id = ${user_id}`;
      }
      // Tilbageholdte tips noteres; næste kørsel starter fra det samme.
      await pg`DELETE FROM email_delivery_logs`;
      return out;
    }

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each([
      ["drip-emails", () => import("./drip-emails/route")],
      ["drip-emails med win-back", () => import("./drip-emails/route")],
      ["inactivity-check", () => import("./inactivity-check/route")],
      ["unbilled-reminder", () => import("./unbilled-reminder/route")],
      ["weekly-summary", () => import("./weekly-summary/route")],
      ["monthly-summary", () => import("./monthly-summary/route")],
      ["daily-digest", () => import("./daily-digest/route")],
      ["deadline-alerts", () => import("./deadline-alerts/route")],
    ])("%s sender det samme med færre opslag", async (job, load) => {
      // Startdatoen styrer også inactivity-check
      const winBack = job !== "drip-emails";
      vi.stubEnv(
        "WIN_BACK_EMAILS_FROM",
        winBack ? "2026-01-01T00:00:00Z" : undefined,
      );
      const { GET } = await load();
      const all = await run(GET, true);
      const picked = await run(GET, false);
      expect(picked.sent).toEqual(all.sent);
      expect(picked.result).toEqual(all.result);
      // Befolkningen skal kunne afsløre en fejl: nogen får mail, ikke alle.
      expect(all.sent.length, job).toBeGreaterThan(2);
      if (job.startsWith("drip-emails")) {
        expect(all.sent.some((mail) => mail.includes("WinBack"))).toBe(winBack);
        expect(all.sent.filter((mail) => mail.includes("lone_age_"))).toEqual([
          expect.stringMatching(/^sendDripNeedHelpEmail .*lone_age_44@/),
        ]);
      }
      if (job === "drip-emails") {
        // En gammel, stille konto slås ikke op, blot fordi den mangler en
        // hjælp-mail, den ikke længere kan få.
        const { usersDueForDrip } = await import("@/lib/cron/candidates");
        const due = await usersDueForDrip(NOW);
        expect(due.has("lone_age_44")).toBe(true);
        expect(due.has("lone_age_60")).toBe(false);
      }
      expect(picked.queries).toBeLessThan(all.queries);
      if (process.env.CRON_COUNTS)
        process.stderr.write(
          `COUNT ${job}: ${all.sent.length} sent, ${all.queries} -> ${picked.queries} queries\n`,
        );
    });
  },
);
