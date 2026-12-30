/**
 * An invoice with a missing price does not leave TimeTrack: every way to issue,
 * send or export it refuses before a number, a mail, a webhook or a call to an
 * accounting system. Drafts can always be saved. Against a real Postgres; mail,
 * webhooks and the accounting systems are fakes that record what reaches them.
 */
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as restMissingPrices } from "@/app/api/v1/invoices/[id]/missing-prices/route";
import { PATCH as restUpdate } from "@/app/api/v1/invoices/[id]/route";
import { POST as restSend } from "@/app/api/v1/invoices/[id]/send/route";
import { POST as restCreate } from "@/app/api/v1/invoices/route";
import { db } from "@/lib/db";
import {
  clients,
  integrationSyncLogs,
  invoiceLines,
  invoices,
  recurringInvoices,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { generateRecurringInvoiceInTx } from "@/lib/recurring-invoices/generate";
import { appCodeOf, missingPriceLinesOf } from "@/lib/trpc/app-code";
import { registerForVat } from "@/lib/trpc/routers/__tests__/provider-read-back";
import {
  type Account,
  deviceCaller,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";
import { settlePaidInvoice } from "@/lib/webhooks/accounting-payment";
import { apiRequest, createApiKey, mcpTool } from "@/test/api-db";
import {
  followBookedInvoice,
  followMark,
  LINK_OPERATION,
} from "./follow-export";
import { markInvoicePaid } from "./mark-paid";
import { loadMissingPriceLines } from "./missing-prices";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

const out = vi.hoisted(() => ({
  mail: vi.fn(),
  pdf: vi.fn(async () => Buffer.from("pdf")),
  webhook: vi.fn(),
  /** Runs when the invoice has been read for its PDF. */
  afterLoad: vi.fn(async () => {}),
}));
vi.mock("@/lib/email/invoice", () => ({ sendInvoiceEmail: out.mail }));
vi.mock("@/lib/invoice-pdf", async (original) => {
  const real = await original<typeof import("@/lib/invoice-pdf")>();
  return {
    ...real,
    renderInvoicePdfBuffer: out.pdf,
    buildInvoicePdfProps: async (
      input: Parameters<typeof real.buildInvoicePdfProps>[0],
    ) => {
      const data = await real.buildInvoicePdfProps(input);
      await out.afterLoad();
      return data;
    },
  };
});
vi.mock("@/lib/webhooks/events", () => ({ emitWebhookEvent: out.webhook }));
const accounting = vi.fn();

beforeEach(() => {
  for (const fake of [out.mail, out.pdf, out.webhook, accounting]) {
    fake.mockClear();
  }
  accounting.mockImplementation(async () => Response.json({}, { status: 500 }));
  vi.stubGlobal("fetch", accounting);
});
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const acc = await seedAccount();
  await registerForVat(acc);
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
      name: "Client Ltd",
      email: "invoice@client.test",
      billyId: "contact-1",
      dineroId: "contact-guid",
      economicCustomerNumber: 77,
    } as never)
    .returning();
  return { acc, clientId: client.id, api: webCaller(acc) };
}
type World = Awaited<ReturnType<typeof setup>>;

/** The line of the entry without a rate, as entryLineDescription writes it. */
const FORGOTTEN = "01.12.2026 – Forgotten";

async function seedEntry(
  { acc, clientId }: World,
  billableRate: string | null,
  description: string,
  hours = "2.00",
) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      description,
      hours,
      billableRate,
      date: new Date("2026-12-01T00:00:00Z"),
    } as never)
    .returning({ id: timeEntries.id });
  return entry.id;
}

/** A saved draft of 1,000: 2 h x 500, 2 h without a rate and 2 h agreed at 0. */
async function mixedDraft(world: World) {
  const ids = [
    await seedEntry(world, "500", "Rated"),
    await seedEntry(world, null, "Forgotten"),
    await seedEntry(world, "0", "Agreed free"),
  ];
  const { invoice } = await world.api.invoices.generateFromTimeEntries({
    clientId: world.clientId,
    timeEntryIds: ids,
  });
  return { id: invoice.id, forgotten: ids[1] };
}

const linesOf = (invoiceId: string) =>
  db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.sortOrder));
const invoiceById = async (id: string) => {
  const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
  return row;
};

const device = (acc: Account) => ({
  api: deviceCaller().extension,
  token: acc.token,
});

type Path = (world: World, id: string) => Promise<unknown>;
/** Every way that answers with a TRPCError. */
const TRPC_PATHS: Record<string, Path> = {
  "web update": ({ api }, id) => api.invoices.update({ id, status: "sent" }),
  "web transition": ({ api }, id) =>
    api.invoices.transition({ id, newStatus: "sent" }),
  "web send": ({ api }, id) => api.invoices.sendEmail({ id }),
  "Billy export": ({ api }, invoiceId) =>
    api.integrations.exportInvoiceToBilly({ invoiceId }),
  "Dinero export": ({ api }, invoiceId) =>
    api.integrations.exportInvoiceToDinero({ invoiceId }),
  "e-conomic export": ({ api }, invoiceId) =>
    api.integrations.exportInvoiceToEconomic({ invoiceId }),
  "device update": ({ acc }, id) => {
    const { api, token } = device(acc);
    return api.invoices.update({ token, data: { id, status: "sent" } });
  },
  "device send": ({ acc }, id) => {
    const { api, token } = device(acc);
    return api.invoices.send({ token, id });
  },
  "device Billy export": ({ acc }, invoiceId) => {
    const { api, token } = device(acc);
    return api.invoices.exportToBilly({ token, data: { invoiceId } });
  },
  "device Dinero export": ({ acc }, invoiceId) => {
    const { api, token } = device(acc);
    return api.invoices.exportToDinero({ token, data: { invoiceId } });
  },
  "device e-conomic export": ({ acc }, invoiceId) => {
    const { api, token } = device(acc);
    return api.invoices.exportToEconomic({ token, data: { invoiceId } });
  },
};

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error,
  );

async function expectNothingLeft(before: typeof invoices.$inferSelect) {
  expect(await invoiceById(before.id)).toEqual(before);
  expect(out.mail).not.toHaveBeenCalled();
  expect(out.pdf).not.toHaveBeenCalled();
  expect(out.webhook).not.toHaveBeenCalled();
  expect(accounting).not.toHaveBeenCalled();
}

const linkToBilly = async ({ acc }: World, id: string) => {
  await db
    .update(invoices)
    .set({ billyInvoiceId: `b-${id}` })
    .where(eq(invoices.id, id));
  await db.insert(integrationSyncLogs).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    integrationType: "billy",
    operation: LINK_OPERATION,
    status: "success",
    metadata: { invoiceId: id, externalId: `b-${id}`, ...followMark() },
  } as never);
  return { provider: "billy", externalId: `b-${id}` } as const;
};

const confirmZero = ({ api }: World, id: string, timeEntryId: string) =>
  api.invoices.setMissingPrices({
    id,
    lines: [{ timeEntryId, confirmZero: true }],
  });

describe.skipIf(!enabled)("a missing price stops the invoice", () => {
  it.each(Object.entries(TRPC_PATHS))(
    "%s: refused with the line, and nothing happens",
    async (_name, path) => {
      const world = await setup();
      const { id, forgotten } = await mixedDraft(world);
      const before = await invoiceById(id);
      out.webhook.mockClear();

      const error = await errorOf(path(world, id));

      expect(appCodeOf(error)).toBe("INVOICE_PRICE_MISSING");
      expect((error as { code: string }).code).toBe("BAD_REQUEST");
      expect((error as Error).message).toContain(FORGOTTEN);
      const line = (await linesOf(id)).find((l) => l.timeEntryId === forgotten);
      expect(missingPriceLinesOf(error)).toEqual([
        {
          lineId: line?.id,
          timeEntryId: forgotten,
          description: FORGOTTEN,
          quantity: "2.00",
        },
      ]);
      await expectNothingLeft(before);

      // Once the 0 is confirmed, the path is not stopped by the price.
      await confirmZero(world, id, forgotten);
      const after = await path(world, id).then(
        () => null,
        (e: unknown) => appCodeOf(e),
      );
      expect(after).toBeNull();
    },
  );

  it("REST answers 422 with the code and the lines, and MCP says what to do", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const before = await invoiceById(id);
    out.webhook.mockClear();
    const key = await createApiKey(world.acc);
    const params = { params: Promise.resolve({ id }) };
    const path = `/api/v1/invoices/${id}`;

    for (const response of [
      await restUpdate(
        apiRequest(key, path, { method: "PATCH", body: { status: "sent" } }),
        params,
      ),
      await restSend(
        apiRequest(key, `${path}/send`, { method: "POST" }),
        params,
      ),
    ]) {
      expect(response.status).toBe(422);
      expect((await response.json()).error).toMatchObject({
        code: "INVOICE_PRICE_MISSING",
        details: { lines: [{ timeEntryId: forgotten, quantity: "2.00" }] },
      });
    }
    const refused = await mcpTool(key, "send_invoice", { id });
    expect(refused.isError).toBe(true);
    expect(refused.texts.join("\n")).toContain("set_missing_prices");
    expect(refused.texts.join("\n")).toContain(forgotten);
    await expectNothingLeft(before);

    const answered = await restMissingPrices(
      apiRequest(key, `${path}/missing-prices`, {
        body: { lines: [{ timeEntryId: forgotten, unitPrice: "700" }] },
      }),
      params,
    );
    expect(answered.status).toBe(200);
    const { dueDate } = await invoiceById(id);
    expect(dueDate).not.toBeNull();
    expect((await answered.json()).data).toEqual({
      lines: [],
      amount: "2400.00",
      invoiceDueDate: dueDate?.toISOString(),
    });
    expect((await mcpTool(key, "send_invoice", { id })).isError).toBe(false);
    expect(out.mail).toHaveBeenCalledTimes(1);
  });

  it("MCP sets the price, and rejects a price and a 0 together", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const key = await createApiKey(world.acc);
    const both = await mcpTool(key, "set_missing_prices", {
      invoiceId: id,
      lines: [{ timeEntryId: forgotten, unitPrice: 700, confirmZero: true }],
    });
    expect(both.isError).toBe(true);
    const result = await mcpTool(key, "set_missing_prices", {
      invoiceId: id,
      lines: [{ timeEntryId: forgotten, unitPrice: 700.5 }],
    });
    expect(result.isError).toBe(false);
    expect((await invoiceById(id)).amount).toBe("2401.00");
  });

  it("an invoice made as sent is refused before it exists, on web and REST", async () => {
    const world = await setup();
    const timeEntryIds = [
      await seedEntry(world, "500", "Rated"),
      await seedEntry(world, null, "Forgotten"),
    ];
    const input = {
      clientId: world.clientId,
      amount: "1000.00",
      issueDate: "2026-12-26",
      timeEntryIds,
    };
    for (const status of ["sent", "paid", "overdue"] as const) {
      const error = await errorOf(
        world.api.invoices.create({ ...input, status }),
      );
      expect(missingPriceLinesOf(error)).toEqual([
        {
          lineId: null,
          timeEntryId: timeEntryIds[1],
          description: FORGOTTEN,
          quantity: "2.00",
        },
      ]);
    }
    const key = await createApiKey(world.acc);
    const rest = await restCreate(
      apiRequest(key, "/api/v1/invoices", {
        body: { ...input, status: "sent" },
      }),
    );
    expect(rest.status).toBe(422);
    expect(out.webhook).not.toHaveBeenCalled();
    expect(
      await db
        .select()
        .from(invoices)
        .where(eq(invoices.organizationId, world.acc.orgId)),
    ).toEqual([]);

    // The same as a draft is saved, also when the whole amount is 0.
    const draft = await world.api.invoices.create({
      ...input,
      amount: "0.00",
      timeEntryIds: [timeEntryIds[1]],
      status: "draft",
    });
    expect(draft).toMatchObject({ amount: "0.00", hoursWithoutRate: 2 });
  });

  it("an amount of 0 is still refused without time that lacks a rate", async () => {
    const world = await setup();
    const free = await seedEntry(world, "0", "Agreed free");
    // The time without a rate does not explain a total of 0 here
    const mixed = [
      await seedEntry(world, "500", "Rated"),
      await seedEntry(world, null, "Forgotten"),
    ];
    for (const timeEntryIds of [undefined, [free], mixed]) {
      await expect(
        world.api.invoices.create({
          clientId: world.clientId,
          amount: "0",
          issueDate: "2026-12-26",
          timeEntryIds,
        }),
      ).rejects.toThrow();
    }
  });

  it("a price saved while the invoice is being sent stops the old copy", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const setPrice = async () => {
      await world.api.invoices.setMissingPrices({
        id,
        lines: [{ timeEntryId: forgotten, unitPrice: "700" }],
      });
    };
    out.afterLoad.mockImplementationOnce(setPrice);
    const error = await errorOf(world.api.invoices.sendEmail({ id }));
    expect(appCodeOf(error)).toBe("INVOICE_PRICE_MISSING");
    expect(out.mail).not.toHaveBeenCalled();
    await world.api.invoices.sendEmail({ id });
    expect(out.mail).toHaveBeenCalledTimes(1);

    // The same for a draft that got its lines meanwhile
    const other = await mixedDraft(world);
    await db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, other.id));
    const read = await db.query.invoices.findFirst({
      where: eq(invoices.id, other.id),
      with: { lines: true, timeEntries: true },
    });
    await world.api.invoices.setMissingPrices({
      id: other.id,
      lines: [{ timeEntryId: other.forgotten, unitPrice: "700" }],
    });
    expect(await loadMissingPriceLines(db, other.id)).toEqual([]);
    expect(await loadMissingPriceLines(db, other.id, read)).toMatchObject([
      { timeEntryId: other.forgotten },
    ]);

    // And for one whose lines are deleted meanwhile
    const emptied = await mixedDraft(world);
    const copy = await db.query.invoices.findFirst({
      where: eq(invoices.id, emptied.id),
      with: { lines: true, timeEntries: true },
    });
    await db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, emptied.id));
    await db
      .update(timeEntries)
      .set({ invoiceId: null })
      .where(eq(timeEntries.invoiceId, emptied.id));
    expect(await loadMissingPriceLines(db, emptied.id)).toEqual([]);
    expect(await loadMissingPriceLines(db, emptied.id, copy)).toMatchObject([
      { timeEntryId: emptied.forgotten },
    ]);
  });

  it("a payment or a booking elsewhere leaves the draft, and tells why once", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const link = await linkToBilly(world, id);
    const before = await invoiceById(id);
    out.webhook.mockClear();
    const paidDate = new Date("2026-12-26T00:00:00Z");
    const there = {
      isBooked: true,
      isPaid: true,
      amounts: { net: 1000, vat: 250, total: 1250 },
      currency: "DKK",
    } as never;

    for (let i = 0; i < 2; i++) {
      expect(await followBookedInvoice(db, link, id, there)).toEqual({
        sent: false,
        blocked: "priceMissing",
      });
    }
    expect(
      await markInvoicePaid(db, {
        invoiceId: id,
        link,
        paidDate,
        previousStatus: "draft",
      }),
    ).toBeNull();
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    expect(
      await settlePaidInvoice(
        "billy",
        link.externalId,
        { ...before, connectedUserId: world.acc.userId } as never,
        paidDate,
      ),
    ).toBe(false);

    expect(await invoiceById(id)).toEqual(before);
    expect(out.webhook).not.toHaveBeenCalled();
    const logs = await db
      .select()
      .from(integrationSyncLogs)
      .where(eq(integrationSyncLogs.status, "error"));
    const mine = logs.filter(
      (l) => (l.metadata as { invoiceId?: string } | null)?.invoiceId === id,
    );
    expect(mine.map((l) => l.operation).sort()).toEqual([
      "follow_invoice",
      "register_payment",
    ]);
    expect(
      mine.find((l) => l.operation === "register_payment")?.errorMessage,
    ).toContain("mangler en pris");

    await confirmZero(world, id, forgotten);
    expect(
      await markInvoicePaid(db, {
        invoiceId: id,
        link,
        paidDate,
        previousStatus: "draft",
      }),
    ).toMatchObject({ status: "paid" });
  });

  it("a recurring invoice stays a draft that counts its missing prices", async () => {
    const world = await setup();
    await seedEntry(world, null, "Forgotten");
    await seedEntry(world, "0", "Agreed free");
    const [template] = await db
      .insert(recurringInvoices)
      .values({
        userId: world.acc.userId,
        organizationId: world.acc.orgId,
        clientId: world.clientId,
        name: "Monthly time",
        interval: "monthly",
        billingMode: "time",
        startDate: "2026-12-01",
        nextRunDate: "2027-01-01",
        anchorDay: 1,
      } as never)
      .returning();
    const result = await db.transaction((tx) =>
      generateRecurringInvoiceInTx(tx, template, "2027-01-01"),
    );
    if (result.status !== "created") throw new Error(result.status);
    expect(result.missingPrices).toBe(1);
    expect((await invoiceById(result.invoiceId)).status).toBe("draft");
    expect(out.mail).not.toHaveBeenCalled();
    expect(
      appCodeOf(
        await errorOf(
          world.api.invoices.update({ id: result.invoiceId, status: "sent" }),
        ),
      ),
    ).toBe("INVOICE_PRICE_MISSING");
  });

  it.each(["sent", "paid", "overdue"] as const)(
    "a %s invoice imported from the desktop app becomes a draft with a reason",
    async (status) => {
      const { acc } = await setup();
      const [missing, rated, typed] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      const entry = (localId: string, billableRate?: string) => ({
        localId,
        clientLocalId: "c",
        data: {
          description: localId,
          hours: 2,
          date: "2026-12-01",
          billableRate,
        },
      });
      const invoice = (
        localId: string,
        amount: string,
        entryLocalIds: string[],
      ) => ({
        localId,
        clientLocalId: "c",
        entryLocalIds,
        paidDate: status === "paid" ? "2026-12-15" : undefined,
        data: {
          amount,
          status,
          issueDate: "2026-12-01",
          dueDate: "2026-12-10",
        },
      });
      const input = {
        token: acc.token,
        dryRun: false,
        clients: [{ localId: "c", data: { name: "No rate" } }],
        entries: [entry(missing), entry(rated, "700"), entry(typed)],
        invoices: [
          invoice("mixed", "1400.00", [missing, rated]),
          // Someone wrote this amount, so it is not a sum of missing prices.
          invoice("typed", "500.00", [typed]),
        ],
      };
      const run = () => deviceCaller().extension.import.run(input as never);

      const first = await run();
      expect(first.errors).toMatchObject([
        { localId: "mixed", message: expect.stringContaining(missing) },
      ]);
      const id = first.ids.invoices.mixed;
      expect(await invoiceById(id)).toMatchObject({
        status: "draft",
        amount: "1400.00",
      });
      expect((await invoiceById(first.ids.invoices.typed)).status).toBe(status);

      // Answered in the app, the same import finishes the invoice.
      await webCaller(acc).invoices.setMissingPrices({
        id,
        lines: [{ timeEntryId: first.ids.entries[missing], confirmZero: true }],
      });
      const again = await run();
      expect(again.errors).toEqual([]);
      expect((await invoiceById(id)).status).toBe(status);
    },
  );
});

describe.skipIf(!enabled)("a draft with a missing price", () => {
  /** What an app sends back when the user saves the draft as it is. */
  const asSaved = (lines: Awaited<ReturnType<typeof linesOf>>) =>
    lines.map((l) => ({
      id: l.id,
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      timeEntryId: l.timeEntryId,
      sortOrder: l.sortOrder,
    }));

  it("is saved and opened again, and an older app that saves it back confirms nothing", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const { api, token } = device(world.acc);
    // Without ids the lines are written anew
    for (const lines of [
      asSaved(await linesOf(id)),
      asSaved(await linesOf(id)).map(({ id: _, ...line }) => line),
    ]) {
      await api.invoices.saveLines({ token, data: { invoiceId: id, lines } });
      const opened = await world.api.invoices.getById({ id });
      expect(opened).toMatchObject({ status: "draft", hoursWithoutRate: 2 });
      expect(opened.missingPriceLines).toMatchObject([
        { timeEntryId: forgotten },
      ]);
    }
  });

  it("stays recognizable when the entry gets a rate, and when its line is edited", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    await db
      .update(timeEntries)
      .set({ billableRate: "0" })
      .where(eq(timeEntries.id, forgotten));
    const [line] = (await linesOf(id)).filter(
      (l) => l.timeEntryId === forgotten,
    );
    await world.api.invoices.updateLine({
      id: line.id,
      description: "Forgotten too",
      quantity: "3",
      unitPrice: "0",
    });
    expect(
      (await world.api.invoices.missingPrices({ id })).lines,
    ).toMatchObject([{ description: "Forgotten too", quantity: "3.00" }]);
  });

  it("a price typed in the editor settles the line, and 0 typed over it does not", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const save = async (unitPrice: string) => {
      const lines = asSaved(await linesOf(id)).map((l) =>
        l.timeEntryId === forgotten ? { ...l, unitPrice } : l,
      );
      await world.api.invoices.saveLines({ invoiceId: id, lines });
      return (await world.api.invoices.missingPrices({ id })).lines.length;
    };
    expect(await save("700")).toBe(0);
    expect((await invoiceById(id)).amount).toBe("2400.00");
    expect(await save("0")).toBe(1);
  });

  it("keeps a confirmed 0 when it is saved again, and sends it", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const { dueDate: invoiceDueDate } = await invoiceById(id);
    expect(await confirmZero(world, id, forgotten)).toEqual({
      lines: [],
      amount: "1000.00",
      invoiceDueDate,
    });
    await world.api.invoices.saveLines({
      invoiceId: id,
      lines: asSaved(await linesOf(id)),
    });
    expect((await linesOf(id)).map((l) => l.priceState).sort()).toEqual([
      "confirmed",
      null,
      null,
    ]);
    await world.api.invoices.sendEmail({ id });
    expect(out.mail).toHaveBeenCalledTimes(1);
    expect(await invoiceById(id)).toMatchObject({
      status: "sent",
      amount: "1000.00",
    });
    // The time itself keeps what was registered.
    const [entry] = await db
      .select()
      .from(timeEntries)
      .where(eq(timeEntries.id, forgotten));
    expect(entry.billableRate).toBeNull();
  });

  it("saves all answers or none, and only for lines of the invoice", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const other = await mixedDraft(world);
    const before = await linesOf(id);
    for (const lines of [
      [
        { timeEntryId: forgotten, unitPrice: "700" },
        { timeEntryId: other.forgotten, unitPrice: "700" },
      ],
      [{ timeEntryId: forgotten, unitPrice: "0" }],
      [{ timeEntryId: forgotten, unitPrice: "700,50" }],
      [{ timeEntryId: forgotten, unitPrice: "700 kr" }],
      [{ timeEntryId: forgotten }],
      [{ confirmZero: true as const }],
    ]) {
      await expect(
        world.api.invoices.setMissingPrices({ id, lines }),
      ).rejects.toThrow();
    }
    expect(await linesOf(id)).toEqual(before);
    // A line with its own price is not overwritten
    const rated = before.find((l) => l.unitPrice === "500.00");
    await expect(
      world.api.invoices.setMissingPrices({
        id,
        lines: [{ lineId: rated?.id, unitPrice: "9" }],
      }),
    ).rejects.toThrow();
    // Sent twice is the same answer
    const { dueDate: invoiceDueDate } = await invoiceById(id);
    for (let i = 0; i < 2; i++) {
      expect(
        await world.api.invoices.setMissingPrices({
          id,
          lines: [{ timeEntryId: forgotten, unitPrice: "700" }],
        }),
      ).toEqual({ lines: [], amount: "2400.00", invoiceDueDate });
    }
  });

  it("is not opened for another organization", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    const stranger = await setup();
    await expect(stranger.api.invoices.missingPrices({ id })).rejects.toThrow();
    await expect(confirmZero(stranger, id, forgotten)).rejects.toThrow();
  });

  it("from before the column: a line of 0 counts when its entry lacks a rate", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    await db
      .update(invoiceLines)
      .set({ priceState: null })
      .where(eq(invoiceLines.invoiceId, id));
    expect(
      (await world.api.invoices.missingPrices({ id })).lines,
    ).toMatchObject([{ timeEntryId: forgotten }]);
  });

  it("without lines gets them when it is answered", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    await db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id));
    expect(
      (await world.api.invoices.missingPrices({ id })).lines,
    ).toMatchObject([{ lineId: null, timeEntryId: forgotten }]);
    const { dueDate: invoiceDueDate } = await invoiceById(id);
    expect(
      await world.api.invoices.setMissingPrices({
        id,
        lines: [{ timeEntryId: forgotten, unitPrice: "700" }],
      }),
    ).toEqual({ lines: [], amount: "2400.00", invoiceDueDate });
    expect(await linesOf(id)).toHaveLength(3);
  });

  it("without lines is judged by the amount it is issued with", async () => {
    const world = await setup();
    const { id } = await mixedDraft(world);
    await db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id));
    await db
      .update(invoices)
      .set({ amount: "1800.00" })
      .where(eq(invoices.id, id));
    const before = await invoiceById(id);
    const { api } = world;
    // 1,000 is what the entries add up to, so the hours without a rate count as 0
    const refused = await errorOf(
      api.invoices.update({ id, amount: "1000.00", status: "sent" }),
    );
    expect(appCodeOf(refused)).toBe("INVOICE_PRICE_MISSING");
    expect(await invoiceById(id)).toEqual(before);
    // An amount someone wrote stands
    await api.invoices.update({ id, amount: "1900.00", status: "sent" });
    expect(await invoiceById(id)).toMatchObject({
      status: "sent",
      amount: "1900.00",
    });
  });

  it("the notes promise no price for time that lacks one", async () => {
    const world = await setup();
    const { id } = await mixedDraft(world);
    const line = (text: string) =>
      invoiceById(id).then((row) =>
        row.notes?.split("\n").find((l) => l.includes(text)),
      );
    expect(await line("Rated")).toContain("×");
    expect(await line("Agreed free")).toContain("×");
    expect(await line("Forgotten")).toBeDefined();
    expect(await line("Forgotten")).not.toMatch(/[×=]/);
  });

  it("an issued invoice is not sent again, and only a 0 can be confirmed on it", async () => {
    const world = await setup();
    const { id, forgotten } = await mixedDraft(world);
    await db
      .update(invoices)
      .set({ status: "sent", invoiceNumber: "1001" })
      .where(eq(invoices.id, id));
    const before = await invoiceById(id);
    expect(appCodeOf(await errorOf(world.api.invoices.sendEmail({ id })))).toBe(
      "INVOICE_PRICE_MISSING",
    );
    await expect(
      world.api.invoices.setMissingPrices({
        id,
        lines: [{ timeEntryId: forgotten, unitPrice: "700" }],
      }),
    ).rejects.toThrow();
    await confirmZero(world, id, forgotten);
    // The invoice itself is the same
    expect(await invoiceById(id)).toEqual(before);
    await world.api.invoices.sendEmail({ id });
    expect(out.mail).toHaveBeenCalledTimes(1);
  });
});
