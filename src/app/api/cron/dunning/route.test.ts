import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Rykkere dedupliceres på mailtype, ikke på det danske emne (#1108):
// emnet oversættes pr. modtager, så en engelsk modtager fik ellers den
// samme rykker hver dag.

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));
const listInvoices = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alunta", () => ({
  alunta: { invoices: { list: listInvoices } },
}));

const state = vi.hoisted(() => ({
  pastDueSince: new Date(),
  sentRows: [] as { userId: string }[],
  where: null as unknown,
  send: [] as Array<Record<string, unknown>>,
  admins: [] as string[],
  banned: false,
}));

vi.mock("@/lib/email/billing", () => ({
  sendPaymentReminderEmail: vi.fn(async (args: Record<string, unknown>) => {
    state.send.push(args);
  }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      subscriptions: {
        findMany: async () => [
          {
            id: "sub-1",
            status: "past_due",
            pastDueSince: state.pastDueSince,
            organizationId: "org-1",
            userId: "u-en",
            stripeCustomerId: null,
            aluntaCustomerId: "cus_1",
            aluntaSubscriptionId: "alunta-sub-1",
          },
        ],
      },
      members: {
        findMany: async () =>
          state.admins.map((id) => ({
            role: "owner",
            user: { id, email: "owner@example.com", name: "Owner" },
          })),
        findFirst: async () => state.admins[0] && { id: "m-1" },
      },
      users: {
        findFirst: async () => ({
          id: "u-en",
          email: "owner@example.com",
          name: "Owner",
          banned: state.banned,
        }),
      },
      sentEmails: {
        findMany: async (args: { where: unknown }) => {
          state.where = args.where;
          return state.sentRows;
        },
      },
    },
  },
}));

import { verifyPaymentLinkToken } from "@/lib/billing/payment-link";
import { GET } from "./route";

const DAY = 24 * 60 * 60 * 1000;
const run = () =>
  (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request("http://localhost/api/cron/dunning"),
  );
const rendered = () => new PgDialect().sqlToQuery(state.where as SQL);

const invoice = {
  uuid: "inv-1",
  number: 1042,
  status: "overdue",
  is_cancelled: false,
  outstanding: 9875,
  currency: "DKK",
  date: "2026-01-01",
  pay_url: "https://app.alunta.com/pay-invoice/1042",
  customer: { uuid: "cus_1" },
  invoice_lines: [{ subscription_uuid: "alunta-sub-1" }],
};
const SUBSCRIPTION_PAGE = /\/dashboard\/settings\/subscription$/;

describe("dunning cron: dedup pr. mailtype", () => {
  beforeEach(() => {
    vi.stubEnv("ALUNTA_API_KEY", "test-billing-enabled");
    state.sentRows = [];
    state.where = null;
    state.send = [];
    state.admins = ["u-en"];
    state.banned = false;
    vi.stubEnv("DUNNING_INVOICE_LINK_FROM", "");
    listInvoices.mockReset().mockResolvedValue({ data: [invoice] });
    state.pastDueSince = new Date(Date.now() - 4 * DAY);
  });

  it("sender ikke igen når modtageren allerede har fået advarslen", async () => {
    state.sentRows = [{ userId: "u-en" }];
    await run();
    expect(state.send).toHaveLength(0);
  });

  it("slår op på den sprogneutrale type med en overgang for gamle rækker", async () => {
    await run();
    const { sql, params } = rendered();
    expect(sql).toContain('"email_type" = $');
    expect(params).toContain("dunning_warning");
    expect(sql).toContain("LIKE");
    expect(params).toContain("Påmindelse%");
    expect(params).not.toContain("Sidste advarsel%");
    // Typen alene skal kunne matche: LIKE må kun gælde de gamle rækker
    expect(params).toContain("dunning_reminder");
  });

  it("sender advarslen når den ikke er sendt før", async () => {
    await run();
    expect(state.send).toHaveLength(1);
    expect(state.send[0]).toMatchObject({
      urgency: "warning",
      userId: "u-en",
    });
  });

  it("bruger typen for sidste advarsel fra dag 7", async () => {
    state.pastDueSince = new Date(Date.now() - 8 * DAY);
    await run();
    expect(state.send).toHaveLength(1);
    expect(state.send[0]).toMatchObject({ urgency: "urgent" });
    const { params } = rendered();
    expect(params).toContain("dunning_urgent");
    expect(params).toContain("Sidste advarsel%");
    expect(params).not.toContain("Påmindelse%");
  });

  describe("betalingslink til én faktura (#1299)", () => {
    const from = (daysAgo: number) =>
      vi.stubEnv(
        "DUNNING_INVOICE_LINK_FROM",
        new Date(Date.now() - daysAgo * DAY).toISOString(),
      );
    const since = (days: number) => {
      state.pastDueSince = new Date(Date.now() - days * DAY - 1000);
    };

    it.each([
      ["ingen værdi", () => vi.stubEnv("DUNNING_INVOICE_LINK_FROM", undefined)],
      ...["", "1", "true", "2027-13-40", "i morgen", "2026-01-01"].map(
        (value): [string, () => unknown] => [
          `ugyldig værdi "${value}"`,
          () => vi.stubEnv("DUNNING_INVOICE_LINK_FROM", value),
        ],
      ),
      ["restance fra før datoen", () => from(1)],
      ["fremtidig dato", () => from(-1)],
    ])("%s: rykkeren er præcis som før", async (_name, setup) => {
      setup();
      for (const [day, expected] of [
        [2, []],
        [3, ["warning"]],
        [5, ["warning"]],
        [6, ["warning"]],
        [7, ["urgent"]],
        [8, ["urgent"]],
      ] as const) {
        state.send = [];
        since(day);
        await run();
        expect(state.send).toEqual(
          expected.map((urgency) => ({
            to: "owner@example.com",
            userName: "Owner",
            urgency,
            daysOverdue: day,
            billingPortalUrl: expect.stringMatching(SUBSCRIPTION_PAGE),
            userId: "u-en",
          })),
        );
      }
      expect(listInvoices).not.toHaveBeenCalled();
    });

    it("sender sidste advarsel på dag 5, når den er tændt", async () => {
      from(30);
      for (const [day, expected] of [
        [2, []],
        [4, ["warning"]],
        [5, ["urgent"]],
        [8, ["urgent"]],
      ] as const) {
        state.send = [];
        since(day);
        await run();
        expect(state.send.map((m) => m.urgency)).toEqual(expected);
      }
    });

    it("linker til abonnementets åbne faktura", async () => {
      from(30);
      await run();
      const payment = state.send[0].payment as {
        url: string;
        invoice: { id: string };
      };
      expect(payment.invoice.id).toBe("inv-1");
      expect(state.send[0].billingPortalUrl).toMatch(
        /\/dashboard\/settings\/subscription\?org=org-1$/,
      );
      const url = new URL(payment.url);
      expect(url.pathname).toBe("/api/billing/pay-invoice");
      expect(
        verifyPaymentLinkToken(url.searchParams.get("token") as string),
      ).toMatchObject({
        subscriptionId: "sub-1",
        userId: "u-en",
        pastDueSince: state.pastDueSince.getTime(),
        provider: "alunta",
        invoiceId: "inv-1",
      });
    });

    it("slår kun fakturaen op én gang for flere modtagere", async () => {
      from(30);
      state.admins = ["u-en", "u-to"];
      await run();
      const urls = state.send.map((m) => (m.payment as { url: string }).url);
      expect(new Set(urls).size).toBe(2);
      expect(listInvoices).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["der ikke er en åben faktura", () => ({ data: [] })],
      [
        "udbyderen fejler",
        () => {
          throw new Error("down");
        },
      ],
    ])("sender rykkeren uden betalingslink, når %s", async (_name, answer) => {
      from(30);
      listInvoices.mockImplementation(async () => answer());
      await run();
      expect(state.send).toHaveLength(1);
      expect(state.send[0]).not.toHaveProperty("payment");
      expect(state.send[0].billingPortalUrl).toMatch(SUBSCRIPTION_PAGE);
    });

    it("giver ikke linket til en modtager uden adgang", async () => {
      from(30);
      state.admins = [];
      await run();
      state.admins = ["u-en"];
      state.banned = true;
      await run();
      expect(state.send).toHaveLength(2);
      for (const mail of state.send) expect(mail).not.toHaveProperty("payment");
    });
  });
});
