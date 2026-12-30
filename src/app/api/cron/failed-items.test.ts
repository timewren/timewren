import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName, type Table } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Et job, hvor enkelte poster fejler, skal give én alarm pr. kørsel: uden id'er
// og query-værdier, med status partial, og uden at de øvrige poster springes
// over. Hvert job kører her sin rigtige rute mod en database, der fejler.

type Rows = Record<string, unknown>[];

const h = vi.hoisted(() => {
  const state = {
    captureException: vi.fn(),
    calls: 0,
    /** Rækker pr. tabel; en tabel uden rækker fejler ved opslag. */
    tables: {} as Record<string, Record<string, unknown>[]>,
    returning: [] as Record<string, unknown>[],
    /** Sat: transaktionen lykkes med dette resultat i stedet for at fejle. */
    transaction: undefined as unknown,
    /** Sat: sendNotification svarer sådan i stedet for at fejle. */
    notify: undefined as (() => Promise<unknown>) | undefined,
    /** Sat: gentagne fakturaer opretter en kladde i stedet for at fejle. */
    recurring: undefined as unknown,
    /** Sat: sletninger lykkes i stedet for at fejle. */
    deletes: false,
  };
  /** Skiftevis to forskellige fejltekster, begge med en bunden værdi. */
  const fail = () => {
    const label = state.calls++ % 2 === 0 ? "A" : "B";
    return Promise.reject(
      new Error(`Failed query: fejl ${label}\nparams: hemmelig-værdi`),
    );
  };
  return { state, fail };
});

vi.mock("@sentry/nextjs", () => ({
  captureException: h.state.captureException,
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, run: unknown) => run,
}));

vi.mock("@/lib/db", () => {
  const rowsFor = (name: string) =>
    name in h.state.tables
      ? Promise.resolve(h.state.tables[name])
      : (h.fail() as Promise<never>);

  function select() {
    let table = "";
    const chain: unknown = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "then") {
            const rows = rowsFor(table);
            return rows.then.bind(rows);
          }
          return (arg: unknown) => {
            if (prop === "from") table = getTableName(arg as Table);
            return chain;
          };
        },
      },
    );
    return chain;
  }

  const query = new Proxy(
    {},
    {
      get: (_t, name: string) => ({
        findMany: () => rowsFor(name),
        findFirst: async () => h.state.tables[name]?.[0],
      }),
    },
  );

  const db = {
    query,
    select,
    update: () => ({
      set: () => ({
        where: () =>
          Object.assign(Promise.resolve(), {
            returning: async () => h.state.returning,
          }),
      }),
    }),
    insert: () => ({ values: () => h.fail() }),
    delete: () => ({
      where: () => (h.state.deletes ? Promise.resolve() : h.fail()),
    }),
    execute: () => h.fail(),
    transaction: async () => h.state.transaction ?? (await h.fail()),
  };
  return { db };
});

vi.mock("@/lib/reports/date-range", async (original) => ({
  ...(await original<typeof import("@/lib/reports/date-range")>()),
  resolveDateRange: () => ({
    start: new Date("2026-02-01T00:00:00Z"),
    end: new Date("2026-02-28T00:00:00Z"),
  }),
}));
vi.mock("@/lib/reports/query", async (original) => ({
  ...(await original<typeof import("@/lib/reports/query")>()),
  loadReportEntries: () => h.fail(),
}));
vi.mock("@/lib/email/mail-brand", () => ({ resolveMailBrand: () => h.fail() }));
vi.mock("@/lib/invoice-pdf", () => ({ buildInvoicePdfProps: () => h.fail() }));
vi.mock("@/lib/email/billing", () => ({
  sendTrialEndingEmail: () => h.fail(),
}));
vi.mock("@/lib/invoices/reminder-rules", async (original) => ({
  ...(await original<typeof import("@/lib/invoices/reminder-rules")>()),
  isReminderDue: () => true,
}));
vi.mock("@/lib/recurring-invoices/plan", () => ({
  ownerAllowsRecurringInvoices: async () => true,
}));
vi.mock("@/lib/recurring-invoices/run", () => ({
  runDueRecurringInvoice: async () => h.state.recurring ?? (await h.fail()),
}));
vi.mock("@/lib/notifications", () => ({
  sendNotification: () => (h.state.notify ?? h.fail)(),
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: () => h.fail() }));
vi.mock("@/lib/webhooks/events", () => ({ emitWebhookEvent: vi.fn() }));
vi.mock("@/lib/webhooks/delivery", () => ({
  cleanupOldDeliveries: async () => ({}),
}));
vi.mock("@/lib/admin/impersonation-audit", () => ({
  sweepExpiredImpersonations: async () => 0,
}));
vi.mock("@/lib/integrations/dinero-oauth", () => ({
  forceRefreshDineroToken: () => h.fail(),
}));
vi.mock("@/lib/integrations/google-calendar", () => ({
  registerWebhookChannel: () => h.fail(),
}));
vi.mock("@/lib/rates/scheduled-service", () => ({
  createDrizzleApplyStore: () => ({}),
  applyDueRateChanges: async () => ({
    due: 2,
    applied: 0,
    skipped: 0,
    failed: 2,
    errors: [
      {
        id: "change-1",
        message: "Failed query: fejl A\nparams: hemmelig-værdi",
      },
      { id: "change-2", message: "Failed query: fejl B" },
    ],
  }),
}));
vi.mock("@/lib/billing/billing-enabled", () => ({
  isBillingEnabled: () => true,
}));
vi.mock("@/lib/billing/auto-seats", () => ({
  syncSeatsToUsage: async () => ({ ok: false, reason: "test" }),
}));
vi.mock("@/lib/alunta", () => ({
  alunta: {
    subscriptions: {
      get: () => h.fail(),
      listAllForCustomer: () => h.fail(),
    },
  },
  resolveAluntaPlanTier: () => "team",
}));
vi.mock("@/lib/admin/churn-risk", () => ({
  calculateChurnRisk: async () => [
    { userId: "user-1", riskScore: 90, reasons: [] },
    { userId: "user-2", riskScore: 90, reasons: [] },
  ],
}));
vi.mock("@/lib/admin/churn-playbooks", () => ({
  CHURN_PLAYBOOKS: [
    { key: "k", label: "l", cooldownDays: 1, matches: () => true },
  ],
}));
vi.mock("@/lib/demo/demo-mode", async (original) => ({
  ...(await original<typeof import("@/lib/demo/demo-mode")>()),
  isDemoMode: () => true,
}));
vi.mock("@/lib/account-deletion", () => ({
  planAccountDeletion: () => h.fail(),
  deleteUserAccountCompletely: () => h.fail(),
}));
vi.mock("@/lib/coverage/load", () => ({
  isEnterpriseEnabled: async () => true,
}));
vi.mock("@/lib/billing/trial-expired-notice", async (original) => ({
  ...(await original<typeof import("@/lib/billing/trial-expired-notice")>()),
  deliverTrialExpiredNotices: async (
    _now: Date,
    failures: { error: string }[],
  ) => {
    failures.push({ error: "fejl A" }, { error: "fejl B" });
    return { sent: 0, skipped: 0, failed: 2, expired: 0 };
  },
}));

const two = (row: Record<string, unknown>): Rows => [
  { ...row, id: "item-1" },
  { ...row, id: "item-2" },
];

const past = new Date("2026-01-01T00:00:00Z");

const JOBS: [string, () => void][] = [
  [
    "invoice-reminders",
    () => {
      h.state.tables.invoices = two({
        dueDate: past,
        status: "overdue",
        clientEmail: "kunde@example.invalid",
        userId: "user-1",
        amount: "100",
      });
      h.state.tables.company_profiles = [];
      h.state.tables.integration_sync_logs = [];
    },
  ],
  [
    "recurring-invoices",
    () => {
      h.state.tables.recurringInvoices = two({ userId: "user-1" });
    },
  ],
  [
    "prepaid-renewals",
    () => {
      h.state.tables.prepaidPackages = two({ userId: "user-1" });
    },
  ],
  ["scheduled-rates", () => {}],
  [
    "client-status-report",
    () => {
      h.state.tables.clients = two({
        email: "kunde@example.invalid",
        userId: "user-1",
        statusReportLastSentAt: null,
      });
    },
  ],
  [
    "report-schedules",
    () => {
      h.state.tables.report_schedules = two({
        userId: "user-1",
        frequency: "daily",
        sendDay: 1,
        lastSentAt: null,
        recipients: [],
        config: { filters: { dateRange: "this_month" }, branding: {} },
      });
    },
  ],
  [
    "refresh-tokens",
    () => {
      h.state.tables.user = two({});
    },
  ],
  [
    "period-closing",
    () => {
      h.state.tables.organizations = two({ periodClosingInterval: "month" });
    },
  ],
  [
    "seat-reconciliation",
    () => {
      h.state.tables.subscriptions = two({
        organizationId: "org-1",
        status: "active",
        aluntaSubscriptionId: "sub-1",
      });
      h.state.tables.verifications = [];
    },
  ],
  ["trial-expire", () => (h.state.transaction = [])],
  [
    "trial-reminder",
    () => {
      h.state.tables.subscriptions = two({
        userId: "user-1",
        userEmail: "kunde@example.invalid",
        trialEndsAt: new Date(Date.now() + 86_400_000),
      });
      h.state.tables.sent_emails = [];
    },
  ],
  [
    "vacation-accrual",
    () => {
      h.state.tables.organizations = [{ id: "org-1" }];
      h.state.tables.employeeProfiles = [
        { userId: "user-1", startDate: "2020-01-01" },
        { userId: "user-2", startDate: "2020-01-01" },
      ];
      h.state.tables.employmentPeriods = [];
      h.state.tables.employment_periods = [];
    },
  ],
  [
    "vacation-year-rollover",
    () => {
      h.state.tables.organizations = [{ id: "org-1" }];
      h.state.tables.vacationBalances = two({
        userId: "user-1",
        organizationId: "org-1",
        periodStart: "2025-01-01",
        periodEnd: "2025-12-31",
      });
      h.state.tables.employeeProfiles = [];
      h.state.tables.organizationModules = [];
    },
  ],
  [
    "calendar-webhook-renew",
    () => {
      h.state.tables.calendarConnections = two({ userId: "user-1" });
    },
  ],
  ["churn-playbooks", () => (h.state.tables.churnPlaybookRuns = [])],
  [
    "demo-cleanup",
    () => {
      h.state.tables.user = two({});
    },
  ],
  [
    "invoice-overdue",
    () => {
      h.state.returning = [
        { id: "item-1", userId: "user-1", amount: "1" },
        { id: "item-2", userId: "user-2", amount: "1" },
      ];
    },
  ],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Første hverdag i marts: statusrapporten er forfalden.
  vi.setSystemTime(new Date("2026-03-02T09:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.state.captureException.mockClear();
  h.state.calls = 0;
  h.state.tables = {};
  h.state.returning = [];
  h.state.transaction = undefined;
  h.state.notify = undefined;
  h.state.recurring = undefined;
  h.state.deletes = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function run(job: string) {
  // report-schedules er en .tsx-rute.
  const route =
    job === "report-schedules"
      ? await import("./report-schedules/route")
      : await import(`./${job}/route.ts`);
  const GET = route.GET as unknown as (
    request: Request,
  ) => Promise<{ itemsFailed?: number }>;
  return GET(new Request(`http://t/api/cron/${job}`));
}

describe.each(JOBS)("cron %s", (job, arrange) => {
  it("giver én alarm for to fejlede poster, uden id'er og værdier", async () => {
    arrange();

    const result = await run(job);

    expect(result.itemsFailed).toBeGreaterThanOrEqual(2);
    expect(h.state.captureException).toHaveBeenCalledOnce();
    const [error, context] = h.state.captureException.mock.calls[0];
    expect(error.message).toContain("fejl A");
    expect(error.message).toContain("fejl B");
    expect(error.message).not.toContain("hemmelig");
    expect(error.message).not.toMatch(/item-|user-|org-|change-/);
    expect(context.tags.route).toBe(`/api/cron/${job}`);
  });
});

// Besked til ejeren, der går tabt: sendNotification kaster kun ved
// databasefejl, mens en afvist mail, push eller Discord kommer tilbage som et
// resultat.
const NOTIFYING_JOBS: [string, () => void][] = [
  [
    "invoice-overdue",
    () => {
      h.state.returning = [{ id: "item-1", userId: "user-1", amount: "1" }];
    },
  ],
  [
    "recurring-invoices",
    () => {
      h.state.tables.recurringInvoices = [{ id: "item-1", userId: "user-1" }];
      h.state.recurring = {
        template: { name: "Aftale" },
        results: [{ status: "created", amount: 100 }],
      };
    },
  ],
  [
    "prepaid-renewals",
    () => {
      h.state.tables.prepaidPackages = [{ id: "item-1", userId: "user-1" }];
      h.state.transaction = { draftInvoiceId: "draft-1" };
    },
  ],
];

const LOST: [string, () => Promise<unknown>][] = [
  [
    "kaster",
    () => Promise.reject(new Error("connection lost\nparams: hemmelig-værdi")),
  ],
  [
    "svarer success=false",
    async () => [
      { channel: "discord", success: true },
      {
        channel: "email",
        success: false,
        error: "connection lost for kunde@example.invalid",
      },
    ],
  ],
];

describe.each(NOTIFYING_JOBS)("cron %s: tabt besked", (job, arrange) => {
  it.each(LOST)("giver en alarm, når sendNotification %s", async (_n, lost) => {
    arrange();
    h.state.notify = lost;

    await run(job);

    expect(h.state.captureException).toHaveBeenCalledOnce();
    const [error] = h.state.captureException.mock.calls[0];
    expect(error.message).toContain("connection lost");
    expect(error.message).not.toMatch(/hemmelig|kunde@|item-|user-/);
  });

  it("er stille, når beskeden bliver sendt", async () => {
    arrange();
    h.state.notify = async () => [{ channel: "email", success: true }];

    await run(job);

    expect(h.state.captureException).not.toHaveBeenCalled();
  });
});

it("cron webhook-cleanup: én alarm, der nævner de fejlede tabeller", async () => {
  // Den rigtige runRetention mod en database, hvor kun dens opslag fejler.
  h.state.deletes = true;

  const result = await run("webhook-cleanup");

  expect(result.itemsFailed).toBeGreaterThanOrEqual(2);
  expect(h.state.captureException).toHaveBeenCalledOnce();
  const [error, context] = h.state.captureException.mock.calls[0];
  expect(error.message).toContain("Retention fejlede for activity_logs");
  expect(error.message).toContain("Retention fejlede for session");
  expect(error.message).toContain("Sammenlægning af AI-loggen fejlede");
  expect(error.message).not.toContain("hemmelig");
  expect(context.tags.route).toBe("/api/cron/webhook-cleanup");
  expect(context.tags["cron.failed"]).toBe(String(result.itemsFailed));
});

it("alle cron-ruter med fejlede poster rapporterer dem", () => {
  // Har deres egen alarm, eller fejler, når kundens egen server er nede.
  const exceptions = ["stability-watch", "migration-drift", "webhook-retry"];
  const root = join(process.cwd(), "src/app/api/cron");
  const silent = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !exceptions.includes(entry.name))
    .filter((entry) => {
      const source = readdirSync(join(root, entry.name))
        .filter((file) => /^route\.tsx?$/.test(file))
        .map((file) => readFileSync(join(root, entry.name, file), "utf8"))
        .join("");
      return (
        source.includes("itemsFailed") &&
        !/capture(CronErrors|RouteError)\(/.test(source)
      );
    })
    .map((entry) => entry.name);

  expect(silent).toEqual([]);
});
