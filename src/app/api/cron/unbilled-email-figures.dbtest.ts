/**
 * The unbilled hours and value in the inactivity and win-back mails must be
 * time that can be invoiced: no prepaid, non-billable or example time. The
 * same hours decide who gets the "time but no invoice" activation mail.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  emailPreferences,
  sessions,
  timeEntries,
  users,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

type Figures = {
  userId: string;
  unbilledHours?: number;
  unbilledValue?: number;
};
const sent = vi.hoisted(() => ({
  inactivity: [] as unknown[],
  winBack: [] as unknown[],
  timeNoInvoice: [] as unknown[],
  clientNoKlippekort: [] as unknown[],
}));

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/telemetry/activation", () => ({
  recordActivation: async () => {},
}));
vi.mock("@/lib/email/engagement", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/engagement")>()),
  sendInactivityEmail: async (params: unknown) => {
    sent.inactivity.push(params);
  },
}));
vi.mock("@/lib/email/drip", async (orig) => {
  const real = await orig<typeof import("@/lib/email/drip")>();
  return {
    ...Object.fromEntries(Object.keys(real).map((k) => [k, async () => {}])),
    sendDripWinBack30Email: async (params: unknown) => {
      sent.winBack.push(params);
    },
    sendDripTimeNoInvoiceEmail: async (params: unknown) => {
      sent.timeNoInvoice.push(params);
    },
    sendDripClientNoKlippekortEmail: async (params: unknown) => {
      sent.clientNoKlippekort.push(params);
    },
  };
});
vi.mock("@/lib/email/signup-welcome", () => ({
  sendPendingWelcome: async () => false,
}));
vi.mock("@/lib/email/verification-reminder", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/verification-reminder")>()),
  remindUnverified: async () => false,
}));

const inactivity = await import("./inactivity-check/route");
const drip = await import("./drip-emails/route");
const run = (handler: unknown) =>
  (handler as (r: Request) => Promise<unknown>)(
    new Request("http://localhost/api/cron"),
  );

const enabled = process.env.TT_DB_TESTS === "1";
// 09:00 in Copenhagen: the daily drip run
const NOW = new Date("2026-12-18T08:00:00Z");
const DAY = 86_400_000;

/** `invoiceable: false` leaves only prepaid, non-billable and example time. */
async function seedInactive(
  days: number,
  { signupDays = 200, invoiceable = true } = {},
): Promise<Account> {
  const account = await seedAccount();
  const at = new Date(NOW.getTime() - days * DAY);
  // The fixture's web session is dated today and would count as recent activity.
  await db.delete(sessions).where(eq(sessions.userId, account.userId));
  await db
    .update(users)
    .set({
      email: `${account.userId}@kunde-post.dk`,
      signupReminders: null,
      createdAt: new Date(NOW.getTime() - signupDays * DAY),
    })
    .where(eq(users.id, account.userId));
  // Feature tips are off by default.
  await db
    .insert(emailPreferences)
    .values({ userId: account.userId, tipsAndTricks: true });
  const [client, demoClient] = await db
    .insert(clients)
    .values([
      { userId: account.userId, organizationId: account.orgId, name: "Kunde" },
      {
        userId: account.userId,
        organizationId: account.orgId,
        name: "Eksempel",
        isDemoData: true,
      },
    ] as never)
    .returning();
  const entry = {
    userId: account.userId,
    organizationId: account.orgId,
    clientId: client.id,
    description: "Arbejde",
    billableRate: "500",
    isBillable: true,
    isBilled: false,
    isPrepaid: false,
    date: at,
    createdAt: at,
  };
  await db
    .insert(timeEntries)
    .values([
      ...(invoiceable ? [{ ...entry, hours: "2" }] : []),
      { ...entry, hours: "3", isPrepaid: true },
      { ...entry, hours: "4", isBillable: false },
      { ...entry, hours: "5", clientId: demoClient.id },
    ] as never);
  return account;
}

const figuresFor = (mails: unknown[], account: Account) =>
  (mails as Figures[])
    .filter((m) => m.userId === account.userId)
    .map(({ unbilledHours, unbilledValue }) => ({
      unbilledHours,
      unbilledValue,
    }));

describe.skipIf(!enabled)("unbilled figures in reminder mails", () => {
  let inactive: Account;
  let gone: Account;
  let newUser: Account;
  let newUserNothingToInvoice: Account;

  beforeAll(async () => {
    inactive = await seedInactive(20);
    gone = await seedInactive(40);
    newUser = await seedInactive(16, { signupDays: 20 });
    newUserNothingToInvoice = await seedInactive(16, {
      signupDays: 20,
      invoiceable: false,
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("WIN_BACK_EMAILS_FROM", "2026-01-01T00:00:00Z");
    await run(inactivity.GET);
    await run(drip.GET);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("inactivity mail counts only time that can be invoiced", () => {
    expect(figuresFor(sent.inactivity, inactive)).toEqual([
      { unbilledHours: 2, unbilledValue: 1000 },
    ]);
  });

  it("win-back mail counts only time that can be invoiced", () => {
    expect(figuresFor(sent.winBack, gone)).toEqual([
      { unbilledHours: 2, unbilledValue: 1000 },
    ]);
  });

  it("new user with invoiceable time gets the mail about time without an invoice", () => {
    expect(figuresFor(sent.timeNoInvoice, newUser)).toEqual([
      { unbilledHours: 2, unbilledValue: undefined },
    ]);
    expect(figuresFor(sent.clientNoKlippekort, newUser)).toEqual([]);
  });

  it("new user with nothing to invoice gets the prepaid card mail instead", () => {
    expect(figuresFor(sent.timeNoInvoice, newUserNothingToInvoice)).toEqual([]);
    expect(
      figuresFor(sent.clientNoKlippekort, newUserNothingToInvoice),
    ).toHaveLength(1);
  });
});
