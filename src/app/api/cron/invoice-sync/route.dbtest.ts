/**
 * e-conomic payment sync against a real Postgres and a fake e-conomic, where
 * drafts and booked invoices have separate number series as in the real one.
 * Each case runs through the cron, the manual status check and the batch check.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, invoices, users } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";

process.env.ENCRYPTION_KEY ??= "a".repeat(64);

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const { GET } = await import("./route");
const enabled = process.env.TT_DB_TESTS === "1";
const CUSTOMER = 77;

interface Booked {
  bookedInvoiceNumber: number;
  customer: { customerNumber: number };
  netAmount: number;
  remainder?: number;
  references?: { other: string };
}
let booked: Booked[] = [];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

async function fakeEconomic(input: string) {
  const url = new URL(input);
  const one = url.pathname.match(/\/invoices\/booked\/(\d+)$/);
  if (one) {
    const hit = booked.find((b) => b.bookedInvoiceNumber === Number(one[1]));
    return hit ? json(hit) : json({ message: "not found" }, 404);
  }
  if (url.pathname.endsWith("/invoices/booked")) {
    const reference = url.searchParams
      .get("filter")
      ?.replace("references.other$eq:", "")
      .replace(/\$(.)/g, "$1");
    return json({
      collection: booked.filter((b) => b.references?.other === reference),
    });
  }
  return json({ message: "not found" }, 404);
}

async function seed(over: Record<string, unknown>) {
  const acc = await seedAccount();
  await db
    .update(users)
    .set({
      autoSyncInvoices: true,
      economicAppSecretToken: encrypt("app-secret"),
      economicAgreementGrantToken: encrypt("grant"),
    } as never)
    .where(eq(users.id, acc.userId));
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      economicCustomerNumber: CUSTOMER,
    } as never)
    .returning();
  const [invoice] = await db
    .insert(invoices)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: client.id,
      invoiceNumber: "2026-(12)",
      amount: "7000.00",
      status: "sent",
      issueDate: new Date("2026-11-01"),
      ...over,
    } as never)
    .returning();
  return { acc, id: invoice.id };
}

const ours = (over: Partial<Booked> = {}): Booked => ({
  bookedInvoiceNumber: 1007,
  customer: { customerNumber: CUSTOMER },
  netAmount: 7000,
  remainder: 0,
  references: { other: "2026-(12)" },
  ...over,
});

const syncs: [string, (acc: Account, invoiceId: string) => Promise<unknown>][] =
  [
    [
      "cron",
      () =>
        (GET as unknown as (r: Request) => Promise<unknown>)(
          new Request("http://localhost/api/cron/invoice-sync"),
        ),
    ],
    [
      "manual check",
      (acc, invoiceId) =>
        webCaller(acc).integrations.syncEconomicInvoiceStatus({ invoiceId }),
    ],
    [
      "batch check",
      (acc) => webCaller(acc).integrations.batchSyncInvoiceStatus(),
    ],
  ];

describe.skipIf(!enabled).each(syncs)("e-conomic status: %s", (_, sync) => {
  beforeEach(async () => {
    booked = [];
    await db.update(users).set({ autoSyncInvoices: false } as never);
    vi.stubGlobal("fetch", vi.fn(fakeEconomic));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function after(over: Record<string, unknown>) {
    const { acc, id } = await seed(over);
    await sync(acc, id);
    const row = await db.query.invoices.findFirst({
      where: eq(invoices.id, id),
    });
    return {
      status: row?.status,
      number: row?.economicInvoiceNumber,
      draft: row?.economicDraftInvoiceNumber,
    };
  }

  it("a booked and settled invoice is paid", async () => {
    booked = [ours()];
    expect(await after({ economicInvoiceNumber: 1007 })).toEqual({
      status: "paid",
      number: 1007,
      draft: null,
    });
  });

  it("another customer's paid invoice with the draft's number changes nothing", async () => {
    booked = [
      ours({
        bookedInvoiceNumber: 45,
        customer: { customerNumber: 12 },
        references: { other: "9999" },
      }),
    ];
    // New exports keep the draft number apart; old ones have it here.
    expect(await after({ economicDraftInvoiceNumber: 45 })).toEqual({
      status: "sent",
      number: null,
      draft: 45,
    });
    expect(await after({ economicInvoiceNumber: 45 })).toEqual({
      status: "sent",
      number: 45,
      draft: null,
    });
  });

  it("the same customer's other invoice of the same amount changes nothing", async () => {
    booked = [
      ours({ bookedInvoiceNumber: 45, references: { other: "2026-(11)" } }),
    ];
    expect(await after({ economicInvoiceNumber: 45 })).toMatchObject({
      status: "sent",
      number: 45,
    });
  });

  it("without a reference, customer and amount must both match", async () => {
    booked = [ours({ references: undefined, netAmount: 6999 })];
    expect(await after({ economicInvoiceNumber: 1007 })).toMatchObject({
      status: "sent",
    });
    booked = [ours({ references: undefined })];
    expect(await after({ economicInvoiceNumber: 1007 })).toMatchObject({
      status: "paid",
    });
  });

  it("a draft booked in e-conomic is found through our reference", async () => {
    booked = [ours({ remainder: 8750 })];
    expect(await after({ economicDraftInvoiceNumber: 45 })).toEqual({
      status: "sent",
      number: 1007,
      draft: 45,
    });
    booked = [ours()];
    expect(await after({ economicInvoiceNumber: 45 })).toMatchObject({
      status: "paid",
      number: 1007,
    });
  });

  it("a missing invoice keeps its link", async () => {
    expect(await after({ economicInvoiceNumber: 45 })).toMatchObject({
      status: "sent",
      number: 45,
    });
  });

  it("a missing balance is not a payment", async () => {
    booked = [ours({ remainder: undefined })];
    expect(await after({ economicInvoiceNumber: 1007 })).toMatchObject({
      status: "sent",
    });
  });
});
