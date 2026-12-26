import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Uden betalingsudbyder (selvhost) må drip-emails hverken sende win-back- eller
// opgraderingsmails (#1014). Med Cloud-env er adfærden som før.

// Udvælgelsen før løkken testes mod en rigtig database
// (src/app/api/cron/route-candidates.integration.test.ts).
vi.mock("@/lib/cron/candidates", () => {
  const everyone = async () => ({ has: () => true });
  return {
    usersDueForDrip: everyone,
    usersWithDeadlines: everyone,
    usersWithTime: everyone,
    usersWithUnbilledTime: everyone,
  };
});
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/cron/get-user-org", () => ({
  getUserOrgId: h.org,
}));
vi.mock("@/lib/utils/sentry", async (orig) => ({
  ...(await orig<typeof import("@/lib/utils/sentry")>()),
  captureRouteError: vi.fn(),
  captureCronErrors: vi.fn(),
}));
vi.mock("@/lib/onboarding/activation", async (orig) => ({
  ...(await orig<typeof import("@/lib/onboarding/activation")>()),
  pickActivationDrip: ({ sent }: { sent: ReadonlySet<string> }) =>
    h.activation && !sent.has(h.activation) ? h.activation : null,
}));
vi.mock("@/lib/email/held-tips", () => ({
  heldTips: async () => h.held,
  holdTip: async (_user: unknown, emailType: string, sentAt: Date) => {
    h.held.push({ emailType, sentAt });
  },
}));

const DAY = 86_400_000;
const h = vi.hoisted(() => ({
  query: undefined as { sql: string; params: unknown[] } | undefined,
  entryHours: [] as number[],
  optedOut: false,
  tips: null as boolean | null,
  activation: null as string | null,
  sub: {} as Record<string, unknown>,
  sentTypes: [] as string[],
  /** Med datoer, når flere dage køres efter hinanden. */
  log: null as { emailType: string; sentAt: Date }[] | null,
  held: [] as { emailType: string; sentAt: Date }[],
  sentDaysAgo: 1,
  org: vi.fn(),
  welcome: vi.fn(),
  pending: false,
  verified: true,
  remind: vi.fn(),
  lastSeenDaysAgo: 90,
  signupDaysAgo: 100,
  trialEndsInDays: 2,
  email: "account+kunde@company.dk",
  primaryOrg: "real-org",
  subscriptionOrg: "real-org",
}));

vi.mock("@/lib/db", async () => {
  const schema = await import("@/lib/db/schema");
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const chain = (
    table?: unknown,
    selection?: { isTest?: import("drizzle-orm").SQL.Aliased },
  ) => {
    const rows = () => {
      if (table === schema.users)
        return [
          {
            user: {
              id: "u1",
              email: h.email,
              name: "Test",
              emailVerified: h.verified,
              signupReminders: h.verified && !h.pending ? null : 0,
              createdAt: new Date(Date.now() - h.signupDaysAgo * DAY),
            },
            prefs:
              h.optedOut || h.tips !== null
                ? { dripEmails: !h.optedOut, tipsAndTricks: h.tips }
                : null,
          },
        ];
      if (table === schema.sentEmails && h.log) return h.log;
      if (table === schema.sentEmails)
        return h.sentTypes.map((emailType) => ({
          emailType,
          sentAt: new Date(Date.now() - h.sentDaysAgo * DAY),
        }));
      if (
        table === schema.timeEntries &&
        selection &&
        "firstEntry" in selection
      ) {
        const at = h.entryHours.map((hours) => Date.now() - hours * 3600000);
        return [
          {
            firstEntry: at.length ? new Date(Math.min(...at)) : null,
            lastEntry: at.length ? new Date(Math.max(...at)) : null,
          },
        ];
      }
      if (table === schema.sessions)
        return [{ createdAt: new Date(Date.now() - h.lastSeenDaysAgo * DAY) }];
      if (selection?.isTest && table) {
        const { params } = new PgDialect().sqlToQuery(selection.isTest.sql);
        return [{ isTest: params.includes("marked-org") }];
      }
      return [];
    };
    const c: Promise<unknown> & Record<string, unknown> = Object.assign(
      Promise.resolve(rows()),
      { from: (t: unknown) => chain(t, selection) } as Record<string, unknown>,
    );
    for (const m of ["where", "orderBy", "limit", "leftJoin"]) c[m] = () => c;
    if (table === schema.users)
      c.where = (filter?: import("drizzle-orm").SQL) => {
        h.query = filter && new PgDialect().sqlToQuery(filter);
        return c;
      };
    return c;
  };
  return {
    db: {
      select: (selection: Parameters<typeof chain>[1]) =>
        chain(undefined, selection),
      query: {
        members: { findFirst: async () => undefined },
        subscriptions: {
          findFirst: async () => ({
            isTrial: true,
            status: "trialing",
            aluntaSubscriptionId: "alunta-1",
            cancelAtPeriodEnd: false,
            organizationId: h.subscriptionOrg,
            trialEndsAt: new Date(Date.now() + h.trialEndsInDays * DAY),
            ...h.sub,
          }),
        },
      },
    },
  };
});

const sent = vi.hoisted(() => ({
  names: [] as string[],
  types: {
    ai: "drip_ai_features",
    clientNoKlippekort: "drip_client_no_klippekort",
    extension: "drip_extension_tips",
    firstWeek: "drip_first_week_stats",
    gettingStarted: "drip_getting_started",
    klippekortTips: "drip_klippekort_tips",
    needHelp: "drip_need_help",
  } as Record<string, string>,
}));
vi.mock("@/lib/email/drip", () => {
  const fn = (name: string) => async () => {
    sent.names.push(name);
    h.log?.push({ emailType: sent.types[name] ?? name, sentAt: new Date() });
  };
  return {
    sendDripDayTwoEmail: fn("dayTwo"),
    sendDripAiFeaturesEmail: fn("ai"),
    sendDripClientNoKlippekortEmail: fn("clientNoKlippekort"),
    sendDripExtensionTipsEmail: fn("extension"),
    sendDripFirstWeekStatsEmail: fn("firstWeek"),
    sendDripGettingStartedEmail: fn("gettingStarted"),
    sendDripKlippekortTipsEmail: fn("klippekortTips"),
    sendDripNeedHelpEmail: fn("needHelp"),
    sendDripNoTimeEntryEmail: fn("noTime"),
    sendDripTimeNoInvoiceEmail: fn("timeNoInvoice"),
    sendDripUpgradeReminderEmail: fn("upgradeReminder"),
    sendDripWinBack30Email: fn("winBack30"),
    sendDripWinBack60Email: fn("winBack60"),
  };
});

vi.mock("@/lib/email/signup-welcome", () => ({
  sendPendingWelcome: h.welcome,
}));
vi.mock("@/lib/email/verification-reminder", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/verification-reminder")>()),
  remindUnverified: h.remind,
}));

import { GET } from "./route";

const run = () =>
  (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request("http://localhost/api/cron/drip-emails"),
  );

describe("drip-emails billing-grene", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T08:00:00Z"));
    h.query = undefined;
    h.entryHours = [];
    h.optedOut = false;
    h.tips = null;
    h.activation = null;
    h.sub = {};
    h.sentTypes = [];
    h.log = null;
    h.held = [];
    h.sentDaysAgo = 1;
    h.org.mockReset().mockImplementation(async () => h.primaryOrg);
    h.welcome.mockReset();
    h.pending = false;
    h.verified = true;
    h.remind.mockReset().mockResolvedValue(true);
    sent.names = [];
    h.lastSeenDaysAgo = 90;
    h.signupDaysAgo = 100;
    h.trialEndsInDays = 2;
    h.email = "account+kunde@company.dk";
    h.primaryOrg = "real-org";
    h.subscriptionOrg = "real-org";
    vi.stubEnv("ALUNTA_API_KEY", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STORE_BILLING_ENABLED", "");
    vi.stubEnv("WIN_BACK_EMAILS_FROM", undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([
    [19.99, false, false, false, false],
    [20, false, false, false, true],
    [24, false, false, false, true],
    [24.01, false, false, false, false],
    [22, true, false, false, false],
    [22, false, true, false, false],
    [22, false, false, true, false],
    [22, "same sitting", false, false, true],
    // 11:00 and 17:00 the same Copenhagen day: still day one
    [22, "later same day", false, false, true],
  ] as const)(
    "first entry %ih ago, second %s, opted out %s, sent %s",
    async (hours, second, optedOut, alreadySent, expected) => {
      h.signupDaysAgo = 2;
      h.lastSeenDaysAgo = 1;
      h.entryHours =
        second === "same sitting"
          ? [hours, hours - 0.5]
          : second === "later same day"
            ? [hours, hours - 6]
            : second
              ? [hours, 1]
              : [hours];
      h.sentTypes = alreadySent ? ["drip_day_two"] : ["drip_welcome"];
      h.optedOut = optedOut;
      await run();
      expect(sent.names).toEqual(expected ? ["dayTwo"] : []);
    },
  );

  it.each(["2026-12-18T08:00:00Z", "2026-07-18T07:00:00Z"])(
    "runs lifecycle mail at 09 Copenhagen only (%s)",
    async (date) => {
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
      h.lastSeenDaysAgo = 1;
      h.signupDaysAgo = 12;
      vi.setSystemTime(new Date(date));
      await run();
      expect(sent.names).toEqual(["upgradeReminder"]);
      vi.setSystemTime(new Date(`${date.slice(0, 10)}T09:00:00Z`));
      await run();
      expect(sent.names).toEqual(["upgradeReminder"]);
    },
  );

  it("catches a 06:30 entry only when sending reopens at 08 Copenhagen", async () => {
    h.signupDaysAgo = 2;
    h.entryHours = [24.5];
    vi.setSystemTime(new Date("2026-12-18T06:00:00Z"));
    await run();
    expect(sent.names).toEqual([]);
    h.entryHours = [25.5];
    vi.setSystemTime(new Date("2026-12-18T07:00:00Z"));
    await run();
    expect(sent.names).toEqual(["dayTwo"]);
    expect(h.query?.params).toEqual([
      "2026-12-16T22:00:00.000Z",
      "2026-12-17T11:00:00.000Z",
      "2026-12-16T07:00:00.000Z",
    ]);
    h.entryHours = [26.5];
    vi.setSystemTime(new Date("2026-12-18T08:00:00Z"));
    await run();
    expect(sent.names).toEqual(["dayTwo"]);
  });

  it("only checks day two on the additional hourly ticks", async () => {
    vi.setSystemTime(new Date("2026-12-18T14:00:00Z"));
    h.signupDaysAgo = 3;
    h.lastSeenDaysAgo = 1;
    h.entryHours = [21];
    await run();
    expect(sent.names).toEqual(["dayTwo"]);
    // Which users the hourly query selects is tested against a database in
    // route.dbtest.ts; here only the window bounds it is given
    expect(h.query?.params).toEqual([
      "2026-12-17T14:00:00.000Z",
      "2026-12-17T18:00:00.000Z",
      "2026-12-16T14:00:00.000Z",
    ]);
    h.entryHours = [21, 1];
    await run();
    expect(sent.names).toEqual(["dayTwo"]);
  });

  it("leaves a pending welcome to the daily run", async () => {
    vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
    h.pending = true;
    h.signupDaysAgo = 1;
    h.entryHours = [21];
    await run();
    expect(h.remind).not.toHaveBeenCalled();
    expect(h.welcome).not.toHaveBeenCalled();
    expect(sent.names).toEqual([]);
  });

  it.each([
    ["2026-12-18T10:00:00Z", 2 / 24, true],
    ["2026-12-18T10:00:00Z", 0.5 / 24, false],
    ["2026-12-18T10:00:00Z", 30 / 24, true],
    ["2026-12-18T10:00:00Z", 50 / 24, false],
    ["2026-12-18T22:00:00Z", 2 / 24, false],
  ] as const)(
    "sends verification reminders on hourly ticks (%s, %d days after signup)",
    async (date, days, expected) => {
      vi.setSystemTime(new Date(date));
      h.verified = false;
      h.signupDaysAgo = days;
      await run();
      expect(h.remind).toHaveBeenCalledTimes(expected ? 1 : 0);
      expect(h.welcome).not.toHaveBeenCalled();
      expect(sent.names).toEqual([]);
    },
  );

  it("retries a pending welcome before later drips", async () => {
    h.pending = true;
    h.welcome.mockResolvedValueOnce(true);
    expect(await run()).toMatchObject({ itemsSucceeded: 1 });
    expect(h.welcome).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
    );
    expect(sent.names).toEqual([]);
  });

  it("skips organization lookups after the last reminder window", async () => {
    h.verified = false;
    await run();
    expect(h.org).not.toHaveBeenCalled();
  });

  it("only sends verification reminders to unverified users outside test workspaces", async () => {
    h.verified = false;
    h.signupDaysAgo = 1;
    expect(await run()).toMatchObject({ itemsSucceeded: 1 });
    h.primaryOrg = "marked-org";
    expect(await run()).toMatchObject({ itemsSucceeded: 0 });
    expect(h.remind).toHaveBeenCalledTimes(1);
    expect(sent.names).toEqual([]);
  });

  it.each(["email", "organization"])(
    "skips a test recipient classified by %s",
    async (kind) => {
      vi.stubEnv("ALUNTA_API_KEY", "test-billing");
      if (kind === "email") h.email = "account+smoke@company.dk";
      else {
        h.primaryOrg = "marked-org";
        h.trialEndsInDays = 10;
      }
      await run();
      expect(sent.names).toEqual([]);
    },
  );

  it("skips a trial reminder for a marked subscription workspace", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    h.lastSeenDaysAgo = 1;
    h.signupDaysAgo = 12;
    h.subscriptionOrg = "marked-org";
    await run();
    expect(sent.names).not.toContain("upgradeReminder");
  });

  it("sends the reminder for a real subscription when the primary workspace is marked", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    h.primaryOrg = "marked-org";
    await run();
    expect(sent.names).toEqual(["upgradeReminder"]);
  });

  it.each([
    [[], true],
    [["drip_trial_booking"], false],
  ])("hjælp-mail efter %j: %s (#1297)", async (types, expected) => {
    h.signupDaysAgo = 8;
    h.lastSeenDaysAgo = 20;
    h.sentTypes = types;
    h.sentDaysAgo = 3; // uden for 48-timers pausen
    await run();
    expect(sent.names.includes("needHelp")).toBe(expected);
  });

  it("selvhost: ingen win-back-mail til inaktiv bruger", async () => {
    await run();
    expect(sent.names).not.toContain("winBack60");
    expect(sent.names).not.toContain("winBack30");
  });

  // Klokken er 2026-12-18T08:00:00Z. Den, der var her for N dage siden, nåede
  // 30-dages-grænsen for N - 30 dage siden og 60-dages-grænsen for N - 60.
  const startDaysAgo = (days: number, plusMs = 0) =>
    new Date(Date.now() - days * DAY + plusMs).toISOString();

  it.each([
    ["30 dage, præcis på startdatoen", 31, [], 1, 0, ["winBack30"]],
    ["30 dage, 1 ms før startdatoen", 31, [], 1, 1, []],
    ["60 dage, præcis på startdatoen", 61, ["30"], 1, 0, ["winBack60"]],
    ["60 dage, 1 ms før startdatoen", 61, ["30"], 1, 1, []],
    // Nåede 30 før startdatoen, men 60 efter: kun 60, og 30 kommer aldrig bagud
    ["60 efter, 30 før", 65, [], 10, 0, ["winBack60"]],
    ["30 før, 60 er sendt", 65, ["60"], 10, 0, []],
    ["begge grænser længe før", 300, [], 10, 0, []],
  ] as const)(
    "win-back tændt: %s",
    async (_name, lastSeen, types, start, plusMs, expected) => {
      vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
      vi.stubEnv("WIN_BACK_EMAILS_FROM", startDaysAgo(start, plusMs));
      h.signupDaysAgo = 400;
      h.trialEndsInDays = 10;
      h.lastSeenDaysAgo = lastSeen;
      h.sentTypes = types.map((type) => `drip_win_back_${type}`);
      h.sentDaysAgo = 3;
      await run();
      expect(sent.names).toEqual(expected);
    },
  );

  // Uden spærren ville de få "har du brug for hjælp" i stedet. Beskeden om, at
  // prøven slutter, er ikke en erstatning og sendes stadig.
  it.each([
    undefined,
    "",
    "1",
    "true",
    "2026-12-01",
    "2026-02-30T00:00:00Z",
    "2026-12-18T08:00:01Z",
  ])("win-back slukket (%j): ingen mail og ingen erstatning", async (value) => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    vi.stubEnv("WIN_BACK_EMAILS_FROM", value);
    h.sentDaysAgo = 3;
    for (const [trial, expected] of [
      [2, ["upgradeReminder"]],
      [10, []],
    ] as const) {
      h.trialEndsInDays = trial;
      for (const [days, types] of [
        [30, []],
        [90, []],
        [90, ["drip_win_back_30"]],
        [90, ["drip_win_back_60"]],
      ] as const) {
        h.lastSeenDaysAgo = days;
        h.sentTypes = [...types];
        sent.names = [];
        await run();
        expect(sent.names).toEqual(expected);
      }
    }
  });

  // Alle andre veje gennem jobbet giver samme mail, uanset startdatoen.
  it.each([
    [
      "hjælp, 29 dage væk",
      { lastSeenDaysAgo: 29, signupDaysAgo: 44 },
      ["needHelp"],
    ],
    [
      "hjælp, begge win-back er sendt",
      {
        signupDaysAgo: 44,
        sentTypes: ["drip_win_back_30", "drip_win_back_60"],
      },
      ["needHelp"],
    ],
    [
      "kom i gang",
      {
        lastSeenDaysAgo: 20,
        signupDaysAgo: 44,
        sentTypes: ["drip_need_help"],
      },
      ["gettingStarted"],
    ],
    ["klippekort", { lastSeenDaysAgo: 1, tips: true }, ["klippekortTips"]],
    ["første uger", { lastSeenDaysAgo: 1, signupDaysAgo: 22 }, ["firstWeek"]],
    ["AI", { lastSeenDaysAgo: 1, signupDaysAgo: 15, tips: true }, ["ai"]],
    [
      "udvidelsen",
      { lastSeenDaysAgo: 1, signupDaysAgo: 11, tips: true },
      ["extension"],
    ],
    [
      "prøven slutter",
      { lastSeenDaysAgo: 1, signupDaysAgo: 28, trialEndsInDays: 2 },
      ["upgradeReminder"],
    ],
    [
      "dag 2",
      { lastSeenDaysAgo: 1, signupDaysAgo: 2, entryHours: [22] },
      ["dayTwo"],
    ],
  ] as [string, Partial<typeof h>, string[]][])(
    "%s: uændret af win-back",
    async (_name, state, expected) => {
      vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
      Object.assign(h, { trialEndsInDays: 10, sentDaysAgo: 3 }, state);
      for (const value of [undefined, startDaysAgo(300)]) {
        vi.stubEnv("WIN_BACK_EMAILS_FROM", value);
        sent.names = [];
        await run();
        expect(sent.names).toEqual(expected);
      }
    },
  );

  // Rækken dag for dag. Med tips slået til sendes alt i den gamle takt; uden
  // tips skal de andre mails komme på præcis de samme dage, hverken før
  // eller i større tal, og de må ikke blive væk.
  it.each([
    ["kunde uden klippekort", 7, () => 1, ["needHelp", "firstWeek"]],
    ["uden kunde", null, () => 1, ["needHelp", "firstWeek"]],
    [
      "aktiv igen efter en pause",
      7,
      (day: number) => (day > 8 && day < 32 ? 14 : 1),
      ["needHelp", "firstWeek"],
    ],
    [
      "aktiv for sent til ugetal",
      null,
      (day: number) => (day > 8 && day < 43 ? 14 : 1),
      ["needHelp"],
    ],
  ] as [string, number | null, (day: number) => number, string[]][])(
    "et tilbageholdt tip flytter eller fjerner ikke andre mails: %s",
    async (_name, activationDay, lastSeen, expected) => {
      const series = async (tips: boolean) => {
        h.log = [];
        h.held = [];
        h.tips = tips;
        const mails: [number, string][] = [];
        for (let day = 0; day <= 70; day++) {
          vi.setSystemTime(Date.parse("2027-01-04T08:00:00Z") + day * DAY);
          h.signupDaysAgo = day;
          h.lastSeenDaysAgo = lastSeen(day);
          h.activation =
            activationDay !== null && day >= activationDay && day < 45
              ? "drip_client_no_klippekort"
              : null;
          sent.names = [];
          await run();
          expect(sent.names.length).toBeLessThanOrEqual(1);
          for (const name of sent.names) mails.push([day, name]);
        }
        return mails;
      };
      const isTip = ([, name]: [number, string]) =>
        ["ai", "clientNoKlippekort", "extension", "klippekortTips"].includes(
          name,
        );
      const on = await series(true);
      const off = await series(false);
      expect(on.some(isTip)).toBe(true);
      expect(off).toEqual(on.filter((mail) => !isTip(mail)));
      expect(off.map(([, name]) => name)).toEqual(
        expect.arrayContaining(expected),
      );
      if (!expected.includes("firstWeek"))
        expect(off.map(([, name]) => name)).not.toContain("firstWeek");
      expect(off.every(([day]) => day < 45)).toBe(true);
    },
  );

  it("en gammel konto, der slår tips til, får kun tips", async () => {
    h.log = [];
    h.tips = true;
    for (let day = 0; day <= 12; day++) {
      vi.setSystemTime(Date.parse("2027-01-04T08:00:00Z") + day * DAY);
      Object.assign(h, { signupDaysAgo: 400 + day, lastSeenDaysAgo: 1 });
      await run();
    }
    expect(sent.names).toEqual(["klippekortTips", "ai", "extension"]);
  });

  // Klokken er 9, og kontoen er præcis så mange dage gammel.
  it.each([
    [13, true],
    [14, true],
    [29, true],
    [30, true],
    [44, true],
    [45, false],
    [46, false],
    [60, false],
    [400, false],
  ])(
    "hjælp og kom i gang ved en konto på %d dage: %s",
    async (days, expected) => {
      vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
      Object.assign(h, {
        trialEndsInDays: 10,
        sentDaysAgo: 3,
        lastSeenDaysAgo: 20,
        signupDaysAgo: days,
      });
      await run();
      h.sentTypes = ["drip_need_help"];
      await run();
      expect(sent.names).toEqual(
        expected ? ["needHelp", "gettingStarted"] : [],
      );
    },
  );

  const TIPS: [string, Partial<typeof h>, string][] = [
    ["klippekort", { signupDaysAgo: 100 }, "klippekortTips"],
    [
      "kunde uden klippekort",
      { signupDaysAgo: 8, activation: "drip_client_no_klippekort" },
      "clientNoKlippekort",
    ],
    // Udvidelsen er sendt, så hjælp-mailen er den næste i rækken.
    ["AI", { signupDaysAgo: 15, sentTypes: ["drip_extension_tips"] }, "ai"],
    ["udvidelsen", { signupDaysAgo: 11 }, "extension"],
  ];
  it.each(TIPS)(
    "tip om %s kræver, at tips er slået til, og erstattes ikke",
    async (_name, state, mail) => {
      vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
      Object.assign(
        h,
        { trialEndsInDays: 10, sentDaysAgo: 3, lastSeenDaysAgo: 13 },
        state,
      );
      // null: rækken mangler. Hverken den eller et nej giver en anden mail.
      for (const tips of [null, false]) {
        h.tips = tips;
        h.held = [];
        await run();
        expect(sent.names).toEqual([]);
        // Pladsen huskes kun, når der er mere i rækken: under 45 dage.
        expect(h.held).toHaveLength(h.signupDaysAgo < 45 ? 1 : 0);
      }
      h.held = [];
      h.tips = true;
      h.optedOut = true;
      await run();
      expect(sent.names).toEqual([]);
      h.optedOut = false;
      await run();
      expect(sent.names).toEqual([mail]);
    },
  );

  it.each([
    ["ingen tid", { activation: "drip_no_time_48h" }, "noTime"],
    [
      "tid uden faktura",
      { activation: "drip_time_no_invoice" },
      "timeNoInvoice",
    ],
    ["første uger", { signupDaysAgo: 22 }, "firstWeek"],
    ["hjælp", { signupDaysAgo: 8 }, "needHelp"],
  ] as [string, Partial<typeof h>, string][])(
    "%s afhænger ikke af tips",
    async (_name, state, mail) => {
      Object.assign(
        h,
        { signupDaysAgo: 20, sentDaysAgo: 3, lastSeenDaysAgo: 1 },
        state,
      );
      await run();
      expect(sent.names).toEqual([mail]);
    },
  );

  // Uændret vindue: fra 5 hele døgn før, til prøven slutter, og kun én gang.
  it.each([
    [6, false],
    [5.99, true],
    [5, true],
    [0.1, true],
    [-0.1, false],
  ])("Alunta-prøve med %d døgn tilbage: %s", async (days, expected) => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    Object.assign(h, {
      trialEndsInDays: days,
      signupDaysAgo: 60,
      lastSeenDaysAgo: 20,
    });
    await run();
    expect(sent.names).toEqual(expected ? ["upgradeReminder"] : []);
    h.sentTypes = ["drip_upgrade_reminder"];
    await run();
    expect(sent.names).toHaveLength(expected ? 1 : 0);
  });

  it.each([
    ["Alunta-prøve", {}, true],
    ["Alunta siger active i prøven", { status: "active" }, true],
    [
      "uden Alunta: trial-reminder dækker",
      { aluntaSubscriptionId: null },
      false,
    ],
    ["opsagt til udløb", { cancelAtPeriodEnd: true }, false],
    [
      "opsagt, adgang til slutdatoen",
      { status: "active", cancelAtPeriodEnd: true },
      false,
    ],
    ["opsagt", { status: "canceled" }, false],
    ["køb i appen", { storeProvider: "apple", storeStatus: "active" }, false],
  ])("prøven slutter, %s: %s", async (_name, sub, expected) => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    Object.assign(h, { sub, lastSeenDaysAgo: 1, signupDaysAgo: 5 });
    h.sentTypes = ["drip_getting_started"];
    await run();
    expect(sent.names).toEqual(expected ? ["upgradeReminder"] : []);
  });

  it("sender stadig velkomst og bekræftelseslink, når win-back er slukket", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    h.pending = true;
    h.welcome.mockResolvedValue(true);
    expect(await run()).toMatchObject({ itemsSucceeded: 1 });
    expect(h.welcome).toHaveBeenCalledTimes(1);
    h.pending = false;
    h.verified = false;
    h.signupDaysAgo = 1;
    expect(await run()).toMatchObject({ itemsSucceeded: 1 });
    expect(h.remind).toHaveBeenCalledTimes(1);
  });

  it.each([
    [1, 1],
    [1.9, 1],
    // Aldrig bagud: efter 48 timer sendes intet, heller ikke til gamle konti
    [2.1, 0],
    [400, 0],
  ])(
    "fravalg af onboarding stopper ikke bekræftelseslinket (%d dage: %d)",
    async (days, times) => {
      vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
      h.optedOut = true;
      h.verified = false;
      h.signupDaysAgo = days;
      await run();
      expect(h.remind).toHaveBeenCalledTimes(times);
      expect(h.welcome).not.toHaveBeenCalled();
      expect(sent.names).toEqual([]);
    },
  );

  it("fravalg af onboarding stopper velkomst og alle drip-mails", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    h.optedOut = true;
    h.pending = true;
    await run();
    h.pending = false;
    for (const days of [1, 20, 90]) {
      h.lastSeenDaysAgo = days;
      await run();
    }
    expect(h.welcome).not.toHaveBeenCalled();
    expect(sent.names).toEqual([]);
  });

  it("selvhost: ingen opgraderingsmail ved udløbende prøveperiode", async () => {
    h.lastSeenDaysAgo = 1;
    h.signupDaysAgo = 12;
    await run();
    expect(sent.names).not.toContain("upgradeReminder");
  });

  it("Cloud-env: opgraderingsmail sendes ved udløbende prøveperiode", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    h.lastSeenDaysAgo = 1;
    h.signupDaysAgo = 12;
    await run();
    expect(sent.names).toEqual(["upgradeReminder"]);
  });
});
