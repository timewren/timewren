import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Påmindelsen efter 14 dage uden aktivitet: slukket i Cloud uden startdato,
// uændret på selvhost. Udvælgelsen testes mod en rigtig database i
// src/app/api/cron/route-candidates.integration.test.ts.
const DAY = 86_400_000;
const NOW = new Date("2027-02-10T09:00:00Z");

const h = vi.hoisted(() => ({
  lastSeenDaysAgo: 20,
  prefs: null as null | Record<string, unknown>,
  sentRecently: false,
  quiet: vi.fn(),
  activation: vi.fn(),
  sent: [] as unknown[],
  captured: vi.fn(),
}));

vi.mock("@/lib/cron/candidates", () => ({ usersGoneQuiet: h.quiet }));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/cron/get-user-org", () => ({ getUserOrgId: async () => null }));
vi.mock("@/lib/email/test-recipient", () => ({
  isTestEmailRecipient: async () => false,
}));
vi.mock("@/lib/email/logger", () => ({
  wasEmailSentRecently: async () => h.sentRecently,
}));
vi.mock("@/lib/email/engagement", () => ({
  sendInactivityEmail: async (mail: unknown) => {
    h.sent.push(mail);
  },
}));
vi.mock("@/lib/invoicing/reminder-figures", () => ({
  loadReminderUnbilled: async () => ({ unbilledHours: 0, unbilledValue: 0 }),
}));
vi.mock("@/lib/telemetry/activation", () => ({
  recordActivation: h.activation,
}));
vi.mock("@/lib/utils/sentry", () => ({
  captureRouteError: vi.fn(),
  captureCronErrors: h.captured,
}));
vi.mock("@/lib/db", async () => {
  const schema = await import("@/lib/db/schema");
  const rows = (table: unknown) => {
    if (table === schema.users)
      return [
        {
          user: { id: "u1", email: "kunde@company.dk", name: "Test" },
          prefs: h.prefs,
        },
      ];
    if (table === schema.sessions)
      return [{ createdAt: new Date(Date.now() - h.lastSeenDaysAgo * DAY) }];
    return [];
  };
  return {
    db: {
      select: () => ({
        from: (table: unknown) => {
          const chain: Promise<unknown> & Record<string, unknown> =
            Object.assign(
              Promise.resolve(rows(table)),
              {} as Record<string, unknown>,
            );
          for (const m of ["where", "orderBy", "limit", "leftJoin"])
            chain[m] = () => chain;
          return chain;
        },
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    },
  };
});

import { GET } from "./route";

const run = async () => {
  h.sent = [];
  const result = await (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request("http://localhost/api/cron/inactivity-check"),
  );
  expect(h.captured).not.toHaveBeenCalled();
  return { mails: h.sent.length, result };
};
/** Brugeren var her for N dage siden og nåede 14 dage for N - 14 siden. */
const startDaysAgo = (days: number, plusMs = 0) =>
  new Date(NOW.getTime() - days * DAY + plusMs).toISOString();

describe("inactivity-check", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STORE_BILLING_ENABLED", "");
    vi.stubEnv("WIN_BACK_EMAILS_FROM", undefined);
    h.lastSeenDaysAgo = 20;
    h.prefs = null;
    h.sentRecently = false;
    h.quiet.mockReset().mockResolvedValue({ has: () => true });
    h.activation.mockReset();
    h.captured.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([undefined, "", "1", "true", "2027-01-01", "2027-02-10T09:00:01Z"])(
    "Cloud uden gyldig startdato (%j): ingen mail, men aktivering registreres",
    async (value) => {
      vi.stubEnv("WIN_BACK_EMAILS_FROM", value);
      for (const days of [14, 20, 29]) {
        h.lastSeenDaysAgo = days;
        for (const prefs of [null, { id: "p1", inactivityReminder: true }]) {
          h.prefs = prefs;
          expect(await run()).toMatchObject({
            mails: 0,
            result: { itemsProcessed: 1, itemsSucceeded: 0, itemsFailed: 0 },
          });
        }
      }
      expect(h.quiet).not.toHaveBeenCalled();
      expect(h.activation).toHaveBeenCalledTimes(6);
    },
  );

  it.each([
    ["præcis på startdatoen", 20, 6, 0, 1],
    ["1 ms før startdatoen", 20, 6, 1, 0],
    ["længe før startdatoen", 29, 1, 0, 0],
  ] as const)(
    "Cloud med startdato, 14 dage nået %s",
    async (_name, seen, start, plusMs, mails) => {
      vi.stubEnv("WIN_BACK_EMAILS_FROM", startDaysAgo(start, plusMs));
      h.lastSeenDaysAgo = seen;
      expect((await run()).mails).toBe(mails);
    },
  );

  it.each([
    [13, 0],
    [14.01, 1],
    [29, 1],
    [30, 0],
    [45, 0],
    [60, 0],
  ])("tændt, %d dage uden aktivitet: %d mail", async (days, mails) => {
    h.lastSeenDaysAgo = days;
    vi.stubEnv("WIN_BACK_EMAILS_FROM", startDaysAgo(300));
    expect((await run()).mails).toBe(mails);
    // Selvhost: samme grænser uden startdato
    vi.stubEnv("ALUNTA_API_KEY", "");
    vi.stubEnv("WIN_BACK_EMAILS_FROM", undefined);
    expect((await run()).mails).toBe(mails);
  });

  it("fravalg og syv dages pause gælder stadig, også på selvhost", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "");
    h.prefs = { id: "p1", inactivityReminder: false };
    expect((await run()).mails).toBe(0);
    h.prefs = {
      id: "p1",
      inactivityReminder: true,
      lastInactivityEmailSentAt: new Date(NOW.getTime() - 6 * DAY),
    };
    expect((await run()).mails).toBe(0);
    h.prefs = null;
    h.sentRecently = true;
    expect((await run()).mails).toBe(0);
  });
});
