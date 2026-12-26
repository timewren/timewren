/**
 * Billable time without an hourly rate against a real Postgres. A missing rate
 * (NULL) and an agreed rate of 0 both give a line of 0, but only the missing
 * one is reported, wherever an invoice is previewed or made. No rate is
 * guessed, and entries and existing invoices are never changed.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  invoiceLines,
  invoices,
  invoiceTemplates,
  projects,
  recurringInvoices,
  timeEntries,
} from "@/lib/db/schema";
import { generateRecurringInvoiceInTx } from "@/lib/recurring-invoices/generate";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup(clientRate: string | null = null) {
  const acc = await seedAccount();
  await seedCompanyProfile(acc);
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Client Ltd",
      defaultHourlyRate: clientRate,
    } as never)
    .returning();
  return { acc, clientId: client.id, api: webCaller(acc) };
}

async function seedProject(
  acc: Account,
  clientId: string,
  hourlyRate: string | null,
) {
  const [project] = await db
    .insert(projects)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      name: "Project",
      hourlyRate,
    } as never)
    .returning();
  return project.id;
}

async function seedEntry(
  acc: Account,
  clientId: string,
  over: Record<string, unknown>,
) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      description: "Work",
      hours: "2.00",
      date: new Date("2026-12-01T00:00:00Z"),
      ...over,
    } as never)
    .returning();
  return entry;
}

const entryById = (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

describe.skipIf(!enabled)("which rate a new entry gets", () => {
  const log = (
    api: ReturnType<typeof webCaller>,
    over: Record<string, unknown>,
  ) =>
    api.time.create({
      description: "Work",
      date: "2026-12-01",
      hours: 2,
      ...over,
    } as never);

  it("inherits the client's rate through a project without one", async () => {
    const { acc, clientId, api } = await setup("700");
    const projectId = await seedProject(acc, clientId, null);
    await log(api, { projectId });
    const [entry] = await api.invoices.getUninvoicedTimeEntries({ clientId });
    expect(entry.billableRate).toBe("700.00");
  });

  it("keeps an agreed project rate of 0 instead of the client's rate", async () => {
    const { acc, clientId, api } = await setup("700");
    const projectId = await seedProject(acc, clientId, "0");
    await log(api, { projectId });
    const [entry] = await api.invoices.getUninvoicedTimeEntries({ clientId });
    expect(entry.billableRate).toBe("0.00");
  });

  it("stays without a rate when none is set anywhere", async () => {
    const { clientId, api } = await setup(null);
    await log(api, { clientId });
    const [entry] = await api.invoices.getUninvoicedTimeEntries({ clientId });
    expect(entry.billableRate).toBeNull();
  });
});

describe.skipIf(!enabled)("invoicing time without an hourly rate", () => {
  it.each(["2026-12-20T12:00:00Z", "2026-12-26T12:00:00Z"])(
    "reports it in every preview and on the draft (registered %s)",
    async (createdAt) => {
      const { acc, clientId, api } = await setup("700");
      const missing = await seedEntry(acc, clientId, {
        billableRate: null,
        createdAt: new Date(createdAt),
      });
      const rated = await seedEntry(acc, clientId, {
        billableRate: "500",
        hours: "1.00",
      });

      const [summary] = await api.invoices.getUninvoicedSummary();
      expect(summary).toMatchObject({ totalAmount: 500, hoursWithoutRate: 2 });
      expect(
        await api.invoices.previewFromTimeEntries({ clientId }),
      ).toMatchObject({ totalAmount: 500, hoursWithoutRate: 2 });
      const preview = await api.invoices.previewLines({ clientId });
      expect(preview.hoursWithoutRate).toBe(2);
      expect(
        Object.fromEntries(
          preview.lineItems.map((l) => [l.timeEntryId, l.missingRate]),
        ),
      ).toEqual({ [missing.id]: true, [rated.id]: false });

      const draft = await api.invoices.generateFromTimeEntries({
        clientId,
        timeEntryIds: [missing.id, rated.id],
      });
      expect(draft).toMatchObject({ totalAmount: 500, hoursWithoutRate: 2 });
      // No rate is guessed, neither on the line nor on the entry.
      const line = draft.lines.find((l) => l.timeEntryId === missing.id);
      expect(line).toMatchObject({ unitPrice: "0.00", amount: "0.00" });
      expect((await entryById(missing.id))?.billableRate).toBeNull();
    },
  );

  it("reports it for an invoice created by hand, unless the amount is typed", async () => {
    const { acc, clientId, api } = await setup("700");
    const make = async (amount: string) => {
      const missing = await seedEntry(acc, clientId, { billableRate: null });
      const rated = await seedEntry(acc, clientId, { billableRate: "500" });
      return api.invoices.create({
        clientId,
        amount,
        issueDate: "2026-12-26",
        timeEntryIds: [missing.id, rated.id],
      });
    };
    const summed = await make("1000.00");
    expect(summed).toMatchObject({ amount: "1000.00", hoursWithoutRate: 2 });
    expect(await api.invoices.getById({ id: summed.id })).toMatchObject({
      hoursWithoutRate: 2,
    });
    expect(await make("5000.00")).toMatchObject({
      amount: "5000.00",
      hoursWithoutRate: 0,
    });
  });

  it("counts only the uncorrected missing rate on a draft with mixed lines", async () => {
    const { acc, clientId, api } = await setup("700");
    const missing = await seedEntry(acc, clientId, { billableRate: null });
    const corrected = await seedEntry(acc, clientId, {
      billableRate: null,
      hours: "3.00",
    });
    const free = await seedEntry(acc, clientId, {
      billableRate: "0",
      hours: "4.00",
    });
    const rated = await seedEntry(acc, clientId, { billableRate: "500" });
    const { invoice, lines, hoursWithoutRate } =
      await api.invoices.generateFromTimeEntries({
        clientId,
        timeEntryIds: [missing.id, corrected.id, free.id, rated.id],
      });
    expect(invoice.amount).toBe("1000.00");
    expect(hoursWithoutRate).toBe(5);

    // The draft editor: one price is corrected, and a line that comes from no
    // time entry is added.
    await api.invoices.saveLines({
      invoiceId: invoice.id,
      lines: [
        ...lines.map((line, sortOrder) => ({
          id: line.id,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.timeEntryId === corrected.id ? "600" : line.unitPrice,
          timeEntryId: line.timeEntryId,
          sortOrder,
        })),
        { description: "Gift", quantity: "7", unitPrice: "0", sortOrder: 4 },
      ],
    });

    expect(await api.invoices.getById({ id: invoice.id })).toMatchObject({
      amount: "2800.00",
      hoursWithoutRate: 2,
    });
    const saved = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoice.id));
    expect(
      Object.fromEntries(saved.map((l) => [l.timeEntryId, l.unitPrice])),
    ).toEqual({
      [missing.id]: "0.00",
      [corrected.id]: "600.00",
      [free.id]: "0.00",
      [rated.id]: "500.00",
      null: "0.00",
    });
    // The time itself keeps what was registered.
    expect((await entryById(corrected.id))?.billableRate).toBeNull();
    expect((await entryById(free.id))?.billableRate).toBe("0.00");
  });

  it("does not report an agreed rate of 0", async () => {
    const { acc, clientId, api } = await setup("700");
    const free = await seedEntry(acc, clientId, { billableRate: "0" });
    const [summary] = await api.invoices.getUninvoicedSummary();
    expect(summary).toMatchObject({ totalAmount: 0, hoursWithoutRate: 0 });
    expect(
      await api.invoices.previewFromTimeEntries({ clientId }),
    ).toMatchObject({ totalAmount: 0, hoursWithoutRate: 0 });
    expect(await api.invoices.previewLines({ clientId })).toMatchObject({
      hoursWithoutRate: 0,
      lineItems: [{ rate: "0.00", missingRate: false }],
    });
    expect(
      await api.invoices.generateFromTimeEntries({
        clientId,
        timeEntryIds: [free.id],
      }),
    ).toMatchObject({ totalAmount: 0, hoursWithoutRate: 0 });
  });

  it("reports it when a project is invoiced for time and materials", async () => {
    const { acc, clientId, api } = await setup("700");
    const projectId = await seedProject(acc, clientId, null);
    await seedEntry(acc, clientId, { projectId, billableRate: null });
    await seedEntry(acc, clientId, { projectId, billableRate: "0" });
    expect(
      await api.jobs.invoicing.preview({
        projectId,
        mode: "time_and_materials",
      }),
    ).toMatchObject({ total: 0, hoursWithoutRate: 2 });
  });

  it("reports the hours the invoice bills when the client rounds", async () => {
    const { acc, clientId, api } = await setup(null);
    await db
      .update(clients)
      .set({
        roundInvoiceHours: true,
        roundingEnabled: true,
        roundingMinutes: 30,
        roundingMethod: "up",
      } as never)
      .where(eq(clients.id, clientId));
    await seedEntry(acc, clientId, { billableRate: null, hours: "1.10" });
    const [summary] = await api.invoices.getUninvoicedSummary();
    expect(summary).toMatchObject({ totalHours: 1.5, hoursWithoutRate: 1.5 });
  });

  it("gives the same amounts whatever the invoice currency", async () => {
    const { acc, clientId, api } = await setup("700");
    await db.insert(invoiceTemplates).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Euro",
      isDefault: true,
      currency: "EUR",
    } as never);
    const missing = await seedEntry(acc, clientId, { billableRate: null });
    const rated = await seedEntry(acc, clientId, { billableRate: "90" });
    expect(
      await api.invoices.generateFromTimeEntries({
        clientId,
        timeEntryIds: [missing.id, rated.id],
      }),
    ).toMatchObject({ totalAmount: 180, hoursWithoutRate: 2 });
  });

  it("shows on a draft made by a recurring invoice", async () => {
    const { acc, clientId, api } = await setup("700");
    await seedEntry(acc, clientId, { billableRate: null });
    await seedEntry(acc, clientId, { billableRate: "0", hours: "3.00" });
    const [template] = await db
      .insert(recurringInvoices)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId,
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
    const id = result.invoiceId;
    expect((await api.invoices.getById({ id })).hoursWithoutRate).toBe(2);
    // A price on the lines settles it.
    await db
      .update(invoiceLines)
      .set({ unitPrice: "700.00" })
      .where(eq(invoiceLines.invoiceId, id));
    expect((await api.invoices.getById({ id })).hoursWithoutRate).toBe(0);
  });

  it("refuses non-billable time, which gets a rate when marked billable", async () => {
    const { acc, clientId, api } = await setup("700");
    const entry = await seedEntry(acc, clientId, {
      billableRate: null,
      isBillable: false,
    });
    const make = () =>
      api.invoices.generateFromTimeEntries({
        clientId,
        timeEntryIds: [entry.id],
      });
    expect(await api.invoices.getUninvoicedSummary()).toEqual([]);
    await expect(make()).rejects.toThrow();
    await api.time.toggleBillable({ id: entry.id, isBillable: true });
    expect(await make()).toMatchObject({
      totalAmount: 1400,
      hoursWithoutRate: 0,
    });
  });

  it("leaves invoiced time and its lines alone when a rate is set later", async () => {
    const { acc, clientId, api } = await setup(null);
    const missing = await seedEntry(acc, clientId, { billableRate: null });
    const rated = await seedEntry(acc, clientId, { billableRate: "500" });
    const ids = [missing.id, rated.id];
    const { invoice } = await api.invoices.generateFromTimeEntries({
      clientId,
      timeEntryIds: ids,
    });
    const linesOf = () =>
      db
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, invoice.id))
        .orderBy(invoiceLines.sortOrder);
    const before = await linesOf();
    await db
      .update(clients)
      .set({ defaultHourlyRate: "900" } as never)
      .where(eq(clients.id, clientId));

    expect(await linesOf()).toEqual(before);
    expect((await entryById(missing.id))?.billableRate).toBeNull();
    expect((await entryById(rated.id))?.billableRate).toBe("500.00");
    const saved = await db.query.invoices.findFirst({
      where: eq(invoices.id, invoice.id),
    });
    expect(saved?.amount).toBe("1000.00");
    expect(await api.invoices.getUninvoicedSummary()).toEqual([]);
    await expect(
      api.invoices.generateFromTimeEntries({ clientId, timeEntryIds: ids }),
    ).rejects.toThrow();
  });
});
