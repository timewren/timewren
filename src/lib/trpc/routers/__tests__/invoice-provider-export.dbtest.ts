/**
 * What Billy, Dinero and e-conomic receive for an invoice, against a real
 * Postgres. The provider APIs are a fake `fetch` that records each request.
 */

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoiceLines,
  invoices,
  invoiceTemplates,
  projects,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { encrypt } from "@/lib/utils/encryption";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

const PROVIDERS = ["billy", "dinero", "economic"] as const;
type Provider = (typeof PROVIDERS)[number];

interface Call {
  method: string;
  path: string;
  headers: Headers;
  body: Record<string, unknown>;
}

const api = {
  calls: [] as Call[],
  delayMs: 0,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Draft and booked numbers are separate series, as in e-conomic. */
async function fakeProvider(url: string, init?: RequestInit) {
  const { pathname } = new URL(url);
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  api.calls.push({
    method,
    path: pathname,
    headers: new Headers(init?.headers),
    body,
  });
  if (api.delayMs) await new Promise((r) => setTimeout(r, api.delayMs));

  if (url.includes("billysbilling")) {
    if (pathname.endsWith("/organization")) {
      return json({ organization: { id: "billy-org" } });
    }
    if (method === "POST") {
      return json({ invoices: [{ id: "b-1", state: "draft" }] });
    }
    return json({ invoices: [{ id: "b-1", state: "approved" }] });
  }
  if (url.includes("dinero")) {
    return json({ Guid: "d-1", TimeStamp: "t1" });
  }
  const customer = pathname.match(/\/customers\/(\d+)$/);
  if (customer) {
    return json({
      customerNumber: Number(customer[1]),
      name: "Kunden i e-conomic",
      address: "Testvej 1",
      zip: "1000",
      city: "København",
      vatZone: { vatZoneNumber: 1 },
    });
  }
  if (pathname.endsWith("/layouts")) {
    return json({ collection: [{ layoutNumber: 19, name: "Standard" }] });
  }
  if (pathname.endsWith("/invoices/drafts") && method === "POST") {
    return json({ draftInvoiceNumber: 45 }, 201);
  }
  if (pathname.endsWith("/invoices/booked") && method === "POST") {
    return json({ bookedInvoiceNumber: 1007 }, 201);
  }
  return json({ message: "not found" }, 404);
}

async function seedWorld() {
  const acc = await seedAccount();
  await db
    .update(users)
    .set({
      billyApiKey: encrypt("billy-test-key"),
      billyDefaultProductId: "product-1",
      dineroApiKey: encrypt("dinero-test-key"),
      dineroOrganizationId: "4711",
      dineroDefaultAccountNumber: 1000,
      economicAppSecretToken: encrypt("app-secret"),
      economicAgreementGrantToken: encrypt("grant"),
      economicDefaultPaymentTermsNumber: 2,
    } as never)
    .where(eq(users.id, acc.userId));
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      email: "faktura@kunde.test",
      billyId: "contact-1",
      dineroId: "contact-guid",
      economicCustomerNumber: 77,
    } as never)
    .returning();
  const [project] = await db
    .insert(projects)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: client.id,
      name: "Site",
    } as never)
    .returning();
  return { acc, client, project };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

/** 10 h x 500 from a time entry, plus a fixed line of 2,000: 7,000. */
async function seedMixedInvoice({ acc, client, project }: World) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      projectId: project.id,
      clientId: client.id,
      description: "Design",
      date: new Date("2026-11-03T10:00:00Z"),
      hours: "10.00",
      billableRate: "500.00",
      isBillable: true,
    } as never)
    .returning();
  const { invoice } = await webCaller(acc).invoices.generateFromTimeEntries({
    clientId: client.id,
    timeEntryIds: [entry.id],
  });
  await db.insert(invoiceLines).values({
    invoiceId: invoice.id,
    description: "Fast pris",
    quantity: "1.00",
    unitPrice: "2000.00",
    amount: "2000.00",
    sortOrder: 5,
  } as never);
  await db
    .update(invoices)
    .set({ amount: "7000.00" } as never)
    .where(eq(invoices.id, invoice.id));
  return invoice.id;
}

function exportTo(
  acc: Account,
  provider: Provider,
  invoiceId: string,
  options: { final?: boolean; combined?: boolean } = {},
): Promise<unknown> {
  const integrations = webCaller(acc).integrations;
  const lineType = options.combined ? "combined" : "per_entry";
  if (provider === "billy") {
    return integrations.exportInvoiceToBilly({
      invoiceId,
      lineType,
      action: options.final ? "approve" : "draft",
    });
  }
  if (provider === "dinero") {
    return integrations.exportInvoiceToDinero({
      invoiceId,
      lineType,
      action: options.final ? "book" : "draft",
    });
  }
  return integrations.exportInvoiceToEconomic({
    invoiceId,
    lineType,
    autoBook: options.final ?? false,
  });
}

/** The created invoice as the provider saw it, in one shape. */
function sentInvoice(provider: Provider) {
  const suffix = provider === "economic" ? "/invoices/drafts" : "/invoices";
  const created = api.calls.filter(
    (c) => c.method === "POST" && c.path.endsWith(suffix),
  );
  expect(created).toHaveLength(1);
  const body = (
    provider === "billy" ? created[0].body.invoice : created[0].body
  ) as Record<string, unknown>;
  const rows = (body.productLines ?? body.lines) as Record<string, never>[];
  return {
    currency: body.currencyId ?? body.currency,
    lines: rows.map((row) => [
      row.quantity,
      row.baseAmountValue ?? row.unitNetPrice ?? row.unitPrice,
    ]),
  };
}

describe.skipIf(!enabled)("invoice export to accounting systems", () => {
  beforeEach(() => {
    api.calls = [];
    api.delayMs = 0;
    vi.stubGlobal("fetch", vi.fn(fakeProvider));
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("e-conomic: two exports at once create and book one invoice", async () => {
    const world = await seedWorld();
    const invoiceId = await seedMixedInvoice(world);
    api.delayMs = 100;
    const results = await Promise.allSettled([
      exportTo(world.acc, "economic", invoiceId, { final: true }),
      exportTo(world.acc, "economic", invoiceId, { final: true }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const posts = api.calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => c.path)).toEqual([
      "/invoices/drafts",
      "/invoices/booked",
    ]);
    const keys = posts.map((c) => c.headers.get("Idempotency-Key"));
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(2);
  });

  it("e-conomic: the draft has every field its schema requires", async () => {
    const world = await seedWorld();
    const invoiceId = await seedMixedInvoice(world);
    await exportTo(world.acc, "economic", invoiceId);
    const draft = api.calls.find((c) => c.path === "/invoices/drafts");
    expect(draft?.body).toMatchObject({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      currency: "DKK",
      customer: { customerNumber: 77 },
      paymentTerms: { paymentTermsNumber: 2 },
      layout: { layoutNumber: 19 },
      recipient: {
        name: "Kunden i e-conomic",
        address: "Testvej 1",
        zip: "1000",
        city: "København",
        vatZone: { vatZoneNumber: 1 },
      },
    });

    // The user's own choice of layout wins over the first one.
    const second = await seedMixedInvoice(world);
    api.calls = [];
    await webCaller(world.acc).integrations.exportInvoiceToEconomic({
      invoiceId: second,
      layoutNumber: 21,
    });
    expect(
      api.calls.find((c) => c.path === "/invoices/drafts")?.body.layout,
    ).toEqual({ layoutNumber: 21 });
  });

  it("e-conomic: a repeated draft has the same key, an edited one another", async () => {
    const world = await seedWorld();
    const invoiceId = await seedMixedInvoice(world);
    const again = async () => {
      api.calls = [];
      await db
        .update(invoices)
        .set({
          economicInvoiceNumber: null,
          economicDraftInvoiceNumber: null,
        } as never)
        .where(eq(invoices.id, invoiceId));
      await exportTo(world.acc, "economic", invoiceId);
      return api.calls
        .find((c) => c.path === "/invoices/drafts")
        ?.headers.get("Idempotency-Key");
    };
    const first = await again();
    expect(first).toBeTruthy();
    expect(await again()).toBe(first);
    await db
      .update(invoiceLines)
      .set({ unitPrice: "2100.00", amount: "2100.00" } as never)
      .where(eq(invoiceLines.sortOrder, 5));
    expect(await again()).not.toBe(first);
  });

  describe.each(PROVIDERS)("%s", (provider) => {
    it("gets every line of the invoice", async () => {
      const world = await seedWorld();
      const invoiceId = await seedMixedInvoice(world);
      await exportTo(world.acc, provider, invoiceId);
      expect(sentInvoice(provider)).toEqual({
        currency: "DKK",
        lines: [
          [10, 500],
          [1, 2000],
        ],
      });
    });

    it("keeps fixed lines apart from combined time", async () => {
      const world = await seedWorld();
      const invoiceId = await seedMixedInvoice(world);
      await exportTo(world.acc, provider, invoiceId, { combined: true });
      expect(sentInvoice(provider).lines).toEqual([
        [10, 500],
        [1, 2000],
      ]);
    });

    it("gets the invoice's currency", async () => {
      const world = await seedWorld();
      await db.insert(invoiceTemplates).values({
        userId: world.acc.userId,
        organizationId: world.acc.orgId,
        name: "Euro",
        currency: "EUR",
        isDefault: true,
      } as never);
      const invoiceId = await seedMixedInvoice(world);
      await exportTo(world.acc, provider, invoiceId);
      expect(sentInvoice(provider).currency).toBe("EUR");
    });

    it.each(["reverse_charge", "export"])(
      "is not contacted for an invoice with %s, also not for a draft",
      async (vatTreatment) => {
        const world = await seedWorld();
        const invoiceId = await seedMixedInvoice(world);
        await db
          .update(invoices)
          .set({ vatTreatment } as never)
          .where(eq(invoices.id, invoiceId));
        for (const final of [false, true]) {
          await expect(
            exportTo(world.acc, provider, invoiceId, { final }),
          ).rejects.toMatchObject({
            code: "BAD_REQUEST",
            message: expect.stringContaining("omvendt betalingspligt"),
          });
        }
        expect(api.calls).toEqual([]);
      },
    );

    it("is not contacted when the template has another VAT rate than 25 %", async () => {
      const world = await seedWorld();
      await db.insert(companyProfiles).values({
        userId: world.acc.userId,
        organizationId: world.acc.orgId,
        name: "Firma",
        email: "firma@test.dk",
        vatRegistered: true,
      } as never);
      const invoiceId = await seedMixedInvoice(world);
      const [template] = await db
        .insert(invoiceTemplates)
        .values({
          userId: world.acc.userId,
          organizationId: world.acc.orgId,
          name: "Nul",
          vatRate: "0.00",
          isDefault: true,
        } as never)
        .returning();
      await expect(
        exportTo(world.acc, provider, invoiceId),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(api.calls).toEqual([]);

      await db
        .update(invoiceTemplates)
        .set({ vatRate: "25.00" } as never)
        .where(eq(invoiceTemplates.id, template.id));
      await exportTo(world.acc, provider, invoiceId);
      expect(sentInvoice(provider).currency).toBe("DKK");
    });
  });
});
