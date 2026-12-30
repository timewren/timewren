/**
 * Invoice exports to Billy, Dinero and e-conomic against a real database and
 * fake providers: which lines are sent, what is stored, and what happens on a
 * repeated export or a provider error. No network calls.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  integrationSyncLogs,
  invoices,
  prepaidPackages,
  projects,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { encrypt } from "@/lib/utils/encryption";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";
import { registerForVat, withReadBack } from "./provider-read-back";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

type Provider = "billy" | "dinero" | "economic";
type Json = Record<string, unknown>;

const requests: { method: string; path: string; body: Json }[] = [];
/** Answers that differ from the defaults in `fakeProvider`, by "METHOD path". */
let overrides: Record<string, { status: number; body: unknown }> = {};

const DEFAULTS: [RegExp, unknown][] = [
  // Billy
  [/^GET .*\/v2\/organization$/, { organization: { id: "billy-org" } }],
  [/^GET .*\/v2\/contacts$/, { contacts: [] }],
  [/^POST .*\/v2\/contacts$/, { contacts: [{ id: "billy-contact" }] }],
  [/^GET .*\/v2\/products$/, { products: [] }],
  [/^POST .*\/v2\/products$/, { products: [{ id: "billy-product" }] }],
  [
    /^POST .*\/v2\/invoices$/,
    { invoices: [{ id: "billy-1", state: "draft" }] },
  ],
  [
    /^PUT .*\/v2\/invoices\/billy-1$/,
    { invoices: [{ id: "billy-1", state: "approved", invoiceNo: "77" }] },
  ],
  // Dinero
  [/^GET \/v1\/123\/contacts$/, { Collection: [] }],
  [/^POST \/v1\/123\/contacts$/, { ContactGuid: "dinero-contact" }],
  [
    /^GET \/v1\/123\/accounts\/entry$/,
    [
      {
        AccountNumber: 1000,
        Name: "Salg",
        Category: "Turnover",
        IsDefaultSalesAccount: true,
      },
    ],
  ],
  [/^POST \/v1\/123\/invoices$/, { Guid: "dinero-1", TimeStamp: "t1" }],
  [/^POST \/v1\/123\/invoices\/dinero-1\/book$/, { TimeStamp: "t2" }],
  // e-conomic
  [/^POST \/customers$/, { customerNumber: 42 }],
  [
    /^GET \/customers\/\d+$/,
    { customerNumber: 42, name: "Kunde ApS", vatZone: { vatZoneNumber: 1 } },
  ],
  [/^GET \/layouts$/, { collection: [{ layoutNumber: 1, name: "Standard" }] }],
  [/^POST \/invoices\/drafts$/, { draftInvoiceNumber: 501 }],
  [/^POST \/invoices\/booked$/, { bookedInvoiceNumber: 9001 }],
];

async function fakeProvider(url: string, init?: RequestInit) {
  const { pathname } = new URL(String(url));
  const method = (init?.method ?? "GET").toUpperCase();
  const key = `${method} ${pathname}`;
  requests.push({
    method,
    path: pathname,
    body: init?.body ? JSON.parse(String(init.body)) : {},
  });
  const override = Object.entries(overrides).find(([k]) => key.endsWith(k));
  const known = DEFAULTS.find(([pattern]) => pattern.test(key));
  const { status, body } = override
    ? override[1]
    : known
      ? { status: 200, body: known[1] }
      : { status: 404, body: { error: `not faked: ${key}` } };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** What the three providers call the same things. */
const PROVIDERS: Record<
  Provider,
  {
    path: RegExp;
    lines: (body: Json) => Json[];
    line: (l: Json) => { text: unknown; hours: unknown; price: unknown };
    stored:
      | "billyInvoiceId"
      | "dineroInvoiceGuid"
      | "economicDraftInvoiceNumber";
    externalId: string | number;
    failOn: string;
    run: (acc: Account, invoiceId: string, extra?: Json) => Promise<unknown>;
  }
> = {
  billy: {
    path: /\/v2\/invoices$/,
    lines: (b) => (b.invoice as Json).lines as Json[],
    line: (l) => ({
      text: l.description,
      hours: l.quantity,
      price: l.unitPrice,
    }),
    stored: "billyInvoiceId",
    externalId: "billy-1",
    failOn: "POST /v2/invoices",
    run: (acc, invoiceId, extra) =>
      webCaller(acc).integrations.exportInvoiceToBilly({
        invoiceId,
        lineTemplate: "{{beskrivelse}}",
        ...extra,
      } as never),
  },
  dinero: {
    path: /\/v1\/123\/invoices$/,
    lines: (b) => b.productLines as Json[],
    line: (l) => ({
      text: l.description,
      hours: l.quantity,
      price: l.baseAmountValue,
    }),
    stored: "dineroInvoiceGuid",
    externalId: "dinero-1",
    failOn: "POST /v1/123/invoices",
    run: (acc, invoiceId, extra) =>
      webCaller(acc).integrations.exportInvoiceToDinero({
        invoiceId,
        lineTemplate: "{{beskrivelse}}",
        ...extra,
      } as never),
  },
  economic: {
    path: /\/invoices\/drafts$/,
    lines: (b) => b.lines as Json[],
    line: (l) => ({
      text: l.description,
      hours: l.quantity,
      price: l.unitNetPrice,
    }),
    stored: "economicDraftInvoiceNumber",
    externalId: 501,
    failOn: "POST /invoices/drafts",
    run: (acc, invoiceId, extra) =>
      webCaller(acc).integrations.exportInvoiceToEconomic({
        invoiceId,
        ...extra,
      } as never),
  },
};

async function seedWorld(opts: { entries?: boolean; linked?: boolean } = {}) {
  const acc = await seedAccount();
  await registerForVat(acc);
  const own = { userId: acc.userId, organizationId: acc.orgId };
  await db
    .update(users)
    .set({
      billyApiKey: encrypt("billy-key"),
      billyDefaultProductId: "time-product",
      billyKlippekortProductId: "card-product",
      dineroApiKey: encrypt("dinero-key"),
      dineroOrganizationId: "123",
      dineroProductGuidTime: "time-guid",
      dineroProductGuidKlippekort: "card-guid",
      economicAppSecretToken: encrypt("app"),
      economicAgreementGrantToken: encrypt("grant"),
      economicDefaultPaymentTermsNumber: 1,
      economicDefaultLayoutNumber: 1,
      economicDefaultProductNumber: "7",
    } as never)
    .where(eq(users.id, acc.userId));
  const [client] = await db
    .insert(clients)
    .values({
      ...own,
      name: "Kunde ApS",
      email: "faktura@kunde.test",
      ...(opts.linked === false
        ? {}
        : {
            billyId: "linked-contact",
            dineroId: "linked-contact",
            economicCustomerNumber: 42,
          }),
    } as never)
    .returning();
  const [invoice] = await db
    .insert(invoices)
    .values({
      ...own,
      invoiceNumber: `T-${acc.userId.slice(-8)}`,
      clientId: client.id,
      amount: "1800",
      status: "draft",
      issueDate: new Date("2026-11-01T00:00:00Z"),
      dueDate: new Date("2026-11-15T00:00:00Z"),
    } as never)
    .returning();
  if (opts.entries !== false) {
    const [project] = await db
      .insert(projects)
      .values({ ...own, name: "Website", clientId: client.id } as never)
      .returning();
    const [card] = await db
      .insert(prepaidPackages)
      .values({
        ...own,
        clientId: client.id,
        name: "Kort",
        totalHours: "10",
        usedHours: "0",
        remainingHours: "10",
        hourlyRate: "800",
        totalValue: "8000",
        purchaseDate: new Date("2026-10-01"),
      } as never)
      .returning();
    const entry = {
      ...own,
      clientId: client.id,
      projectId: project.id,
      invoiceId: invoice.id,
      isBilled: true,
      date: new Date("2026-11-01T00:00:00Z"),
    };
    await db.insert(timeEntries).values([
      { ...entry, description: "A design", hours: "2", billableRate: "500" },
      {
        ...entry,
        description: "B support",
        hours: "1",
        billableRate: "800",
        prepaidPackageId: card.id,
      },
    ] as never);
  }
  return { acc, client, invoice };
}

const sentInvoices = (provider: Provider) =>
  requests.filter(
    (r) => r.method === "POST" && PROVIDERS[provider].path.test(r.path),
  );

function sentLines(provider: Provider) {
  const [request] = sentInvoices(provider);
  const { lines, line } = PROVIDERS[provider];
  return lines(request.body)
    .map(line)
    .sort((a, b) => String(a.text).localeCompare(String(b.text)));
}

const stored = (id: string) =>
  db.query.invoices.findFirst({ where: eq(invoices.id, id) });

async function exportLogs(acc: Account, provider: Provider) {
  const rows = await db
    .select({ status: integrationSyncLogs.status })
    .from(integrationSyncLogs)
    .where(
      and(
        eq(integrationSyncLogs.userId, acc.userId),
        eq(integrationSyncLogs.integrationType, provider),
        eq(integrationSyncLogs.operation, "export_invoice"),
      ),
    );
  return rows.map((r) => r.status);
}

describe.skipIf(!enabled)("invoice exports", () => {
  beforeEach(() => {
    requests.length = 0;
    overrides = {};
    vi.stubGlobal("fetch", vi.fn(withReadBack(fakeProvider)));
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(["billy", "dinero", "economic"] as const)("%s", (provider) => {
    const { run, stored: column, externalId, failOn } = PROVIDERS[provider];

    it("sends one line per time entry and stores the provider's id", async () => {
      const { acc, invoice } = await seedWorld();
      await run(acc, invoice.id);

      expect(sentLines(provider)).toEqual([
        { text: "A design", hours: 2, price: 500 },
        { text: "B support", hours: 1, price: 800 },
      ]);
      expect((await stored(invoice.id))?.[column]).toBe(externalId);
      expect(await exportLogs(acc, provider)).toEqual(["success"]);
    });

    it("sends one combined line with the total hours and average rate", async () => {
      const { acc, invoice } = await seedWorld();
      await run(acc, invoice.id, { lineType: "combined" });

      const lines = sentLines(provider);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ hours: 3, price: 600 });
    });

    it("sends the invoice amount as one line when it has no entries", async () => {
      const { acc, invoice } = await seedWorld({ entries: false });
      await run(acc, invoice.id);

      expect(sentLines(provider)).toEqual([
        { text: "Konsulentarbejde", hours: 1, price: 1800 },
      ]);
    });

    it("creates a missing customer once and remembers it", async () => {
      const { acc, client, invoice } = await seedWorld({ linked: false });
      await run(acc, invoice.id);

      const created = requests.filter(
        (r) => r.method === "POST" && /\/(contacts|customers)$/.test(r.path),
      );
      expect(created).toHaveLength(1);
      const saved = await db.query.clients.findFirst({
        where: eq(clients.id, client.id),
      });
      expect(
        {
          billy: saved?.billyId,
          dinero: saved?.dineroId,
          economic: saved?.economicCustomerNumber,
        }[provider],
      ).toBe(
        { billy: "billy-contact", dinero: "dinero-contact", economic: 42 }[
          provider
        ],
      );
    });

    it("refuses a repeated export without calling the provider", async () => {
      const { acc, invoice } = await seedWorld();
      await run(acc, invoice.id);
      await expect(run(acc, invoice.id)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(sentInvoices(provider)).toHaveLength(1);
    });

    it("logs a provider error and leaves the invoice free to export again", async () => {
      const { acc, invoice } = await seedWorld();
      const body = { errorCode: "E1", message: "Afvist" };
      overrides = { [failOn]: { status: 422, body } };
      await expect(run(acc, invoice.id)).rejects.toThrow();
      expect((await stored(invoice.id))?.[column]).toBeNull();
      expect(await exportLogs(acc, provider)).toEqual(["error"]);

      overrides = {};
      await run(acc, invoice.id);
      expect((await stored(invoice.id))?.[column]).toBe(externalId);
    });

    it("refuses an invoice from another organisation", async () => {
      const { invoice } = await seedWorld();
      const { acc: other } = await seedWorld();
      await expect(run(other, invoice.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(requests).toEqual([]);
    });

    it("refuses when the integration is not connected", async () => {
      const { invoice, acc } = await seedWorld();
      await db
        .update(users)
        .set({
          billyApiKey: null,
          dineroApiKey: null,
          economicAppSecretToken: null,
        })
        .where(eq(users.id, acc.userId));
      await expect(run(acc, invoice.id)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(requests).toEqual([]);
    });
  });

  it.each([
    [
      "billy",
      "GET /v2/contacts",
      { contacts: [{ id: "existing", registrationNo: "12345678" }] },
    ],
    [
      "dinero",
      "GET /v1/123/contacts",
      { Collection: [{ contactGuid: "existing", vatNumber: "12345678" }] },
    ],
  ] as const)(
    "%s: reuses a contact with the same CVR number",
    async (provider, route, body) => {
      const { acc, client, invoice } = await seedWorld({ linked: false });
      await db
        .update(clients)
        .set({ cvrNumber: "12345678" })
        .where(eq(clients.id, client.id));
      overrides = { [route]: { status: 200, body } };
      await PROVIDERS[provider].run(acc, invoice.id);

      const saved = await db.query.clients.findFirst({
        where: eq(clients.id, client.id),
      });
      expect(provider === "billy" ? saved?.billyId : saved?.dineroId).toBe(
        "existing",
      );
      expect(
        requests.some(
          (r) => r.method === "POST" && r.path.endsWith("/contacts"),
        ),
      ).toBe(false);
    },
  );

  describe("prepaid hours use their own product", () => {
    it("Billy", async () => {
      const { acc, invoice } = await seedWorld();
      await PROVIDERS.billy.run(acc, invoice.id);
      const [{ body }] = sentInvoices("billy");
      expect(PROVIDERS.billy.lines(body)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            description: "A design",
            productId: "time-product",
          }),
          expect.objectContaining({
            description: "B support",
            productId: "card-product",
          }),
        ]),
      );
    });

    it("Dinero", async () => {
      const { acc, invoice } = await seedWorld();
      await PROVIDERS.dinero.run(acc, invoice.id);
      const [{ body }] = sentInvoices("dinero");
      expect(PROVIDERS.dinero.lines(body)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            description: "A design",
            productGuid: "time-guid",
          }),
          expect.objectContaining({
            description: "B support",
            productGuid: "card-guid",
          }),
        ]),
      );
    });
  });

  it("fills in the line template", async () => {
    const { acc, invoice } = await seedWorld();
    const lineTemplate =
      "{{klient}}/{{projekt}}: {{beskrivelse}} {{dato}} {{tid}} {{tidsforbrug}}";
    await PROVIDERS.billy.run(acc, invoice.id, { lineTemplate });
    await PROVIDERS.dinero.run(acc, invoice.id, { lineTemplate });
    for (const provider of ["billy", "dinero"] as const) {
      expect(sentLines(provider)[0].text).toBe(
        "Kunde ApS/Website: A design 1.11.2026 02:00 2 t",
      );
    }
  });

  describe("accounts and products", () => {
    it("Billy: creates and remembers a default product when none is chosen", async () => {
      const { acc, invoice } = await seedWorld();
      await db
        .update(users)
        .set({ billyDefaultProductId: null, billyKlippekortProductId: null })
        .where(eq(users.id, acc.userId));
      await PROVIDERS.billy.run(acc, invoice.id);
      const user = await db.query.users.findFirst({
        where: eq(users.id, acc.userId),
      });
      expect(user?.billyDefaultProductId).toBe("billy-product");
    });

    it("Dinero: uses the default sales account", async () => {
      const { acc, invoice } = await seedWorld();
      await PROVIDERS.dinero.run(acc, invoice.id);
      const [{ body }] = sentInvoices("dinero");
      expect(PROVIDERS.dinero.lines(body).map((l) => l.accountNumber)).toEqual([
        1000, 1000,
      ]);
    });

    it("Dinero: refuses without a sales account", async () => {
      const { acc, invoice } = await seedWorld();
      overrides = {
        "GET /v1/123/accounts/entry": { status: 200, body: [] },
      };
      await expect(PROVIDERS.dinero.run(acc, invoice.id)).rejects.toMatchObject(
        { code: "BAD_REQUEST" },
      );
      expect(sentInvoices("dinero")).toEqual([]);
    });

    it("e-conomic: refuses without payment terms", async () => {
      const { acc, invoice } = await seedWorld();
      await db
        .update(users)
        .set({ economicDefaultPaymentTermsNumber: null })
        .where(eq(users.id, acc.userId));
      await expect(
        PROVIDERS.economic.run(acc, invoice.id),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(requests).toEqual([]);
    });
  });

  it("books directly when asked to", async () => {
    const first = await seedWorld();
    expect(
      await PROVIDERS.billy.run(first.acc, first.invoice.id, {
        action: "approve",
      }),
    ).toMatchObject({ state: "approved", invoiceNumber: "77" });
    expect(
      await PROVIDERS.dinero.run(first.acc, first.invoice.id, {
        action: "book",
      }),
    ).toMatchObject({ status: "Booked" });
    expect(
      await PROVIDERS.economic.run(first.acc, first.invoice.id, {
        autoBook: true,
      }),
    ).toMatchObject({ bookedInvoiceNumber: 9001 });
  });
});
