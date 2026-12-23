/**
 * "Use rounding on invoices" per client, against a real Postgres: off by
 * default, and when on, every preview shows the numbers the invoice gets.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  invoiceLines,
  invoices,
  projects,
  recurringInvoices,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { generateRecurringInvoiceInTx } from "@/lib/recurring-invoices/generate";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

const halfHourUp = {
  roundingEnabled: true,
  roundingMinutes: 30,
  roundingMethod: "up",
};

async function setup(client: Record<string, unknown> = {}) {
  const acc = await seedAccount();
  await seedCompanyProfile(acc);
  const [row] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      ...client,
    } as never)
    .returning();
  return { acc, clientId: row.id, api: webCaller(acc) };
}

async function seedEntry(acc: Account, over: Record<string, unknown>) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      description: "Arbejde",
      hours: "1.10",
      billableRate: "500",
      date: new Date("2026-12-01T00:00:00Z"),
      ...over,
    } as never)
    .returning();
  return entry;
}

async function seedProject(
  acc: Account,
  clientId: string,
  over: Record<string, unknown> = {},
) {
  const [project] = await db
    .insert(projects)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      name: "Projekt",
      ...over,
    } as never)
    .returning();
  return project;
}

const linesOf = (invoiceId: string) =>
  db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));

/** Hours and amount in the three previews and on the generated draft. */
async function allNumbers(api: ReturnType<typeof webCaller>, clientId: string) {
  const list = await api.invoices.getUninvoicedTimeEntries({ clientId });
  const [summary] = await api.invoices.getUninvoicedSummary();
  const preview = await api.invoices.previewFromTimeEntries({ clientId });
  const { invoice, lines, totalAmount, lineItems } =
    await api.invoices.generateFromTimeEntries({
      clientId,
      timeEntryIds: preview.entryIds,
    });
  return {
    list: list.reduce((sum, e) => sum + Number(e.hours), 0),
    summary: [summary.totalHours, summary.totalAmount],
    project: summary.projects.map((p) => [p.hours, p.amount]),
    preview: [preview.totalHours, preview.totalAmount],
    draft: [Number(lines[0].quantity), Number(invoice.amount)],
    result: [lineItems[0].hours, totalAmount],
    notes: invoice.notes,
  };
}

describe.skipIf(!enabled)("rounding on invoices", () => {
  it("is off by default, also when the client rounds time", async () => {
    const { acc, clientId, api } = await setup(halfHourUp);
    await seedEntry(acc, { clientId });
    expect(await allNumbers(api, clientId)).toMatchObject({
      list: 1.1,
      summary: [1.1, 550],
      preview: [1.1, 550],
      draft: [1.1, 550],
      result: [1.1, 550],
    });
  });

  it("gives every preview and the invoice the same rounded numbers", async () => {
    const { acc, clientId, api } = await setup({
      ...halfHourUp,
      roundInvoiceHours: true,
    });
    const project = await seedProject(acc, clientId);
    const entry = await seedEntry(acc, { projectId: project.id });
    const numbers = await allNumbers(api, clientId);
    expect(numbers).toMatchObject({
      list: 1.5,
      summary: [1.5, 750],
      project: [[1.5, 750]],
      preview: [1.5, 750],
      draft: [1.5, 750],
      result: [1.5, 750],
    });
    expect(numbers.notes).toContain("1,5");
    // The registered time itself is never changed.
    const stored = await db.query.timeEntries.findFirst({
      where: eq(timeEntries.id, entry.id),
    });
    expect(stored?.hours).toBe("1.10");
  });

  it("rounds the invoice made from the New invoice page", async () => {
    const { acc, clientId, api } = await setup({
      ...halfHourUp,
      roundInvoiceHours: true,
    });
    const entry = await seedEntry(acc, { clientId });
    const created = await api.invoices.create({
      clientId,
      amount: "750.00",
      issueDate: "2026-12-10",
      timeEntryIds: [entry.id],
    });
    expect(await linesOf(created.id)).toMatchObject([
      { quantity: "1.50", amount: "750.00" },
    ]);
  });

  it("follows the project's rule, then the client's, then the person's", async () => {
    const { acc, clientId, api } = await setup({ roundInvoiceHours: true });
    const member = await seedMember(acc);
    await db
      .update(users)
      .set({ ...halfHourUp, roundingMinutes: 60 } as never)
      .where(eq(users.id, member.userId));
    const project = await seedProject(acc, clientId, {
      ...halfHourUp,
      roundingMinutes: 15,
    });
    await seedEntry(acc, { clientId, projectId: project.id });
    await seedEntry(acc, { clientId });
    await seedEntry(member, { clientId });
    const hours = async () =>
      (await api.invoices.getUninvoicedTimeEntries({ clientId }))
        .map((e) => e.hours)
        .sort();
    // The rule of whoever registered the time, not of whoever is looking.
    expect(await hours()).toEqual(["1.10", "1.25", "2.00"]);
    await db
      .update(clients)
      .set(halfHourUp as never)
      .where(eq(clients.id, clientId));
    expect(await hours()).toEqual(["1.25", "1.50", "1.50"]);
  });

  it("does not round 10 stored minutes up to 20", async () => {
    const { acc, clientId, api } = await setup({
      ...halfHourUp,
      roundingMinutes: 10,
      roundInvoiceHours: true,
    });
    await seedEntry(acc, { clientId, hours: "0.17" });
    const [entry] = await api.invoices.getUninvoicedTimeEntries({ clientId });
    expect(entry.hours).toBe("0.17");
  });

  it("leaves invoices alone when the setting changes", async () => {
    const { acc, clientId, api } = await setup(halfHourUp);
    const entry = await seedEntry(acc, { clientId });
    const { invoice } = await api.invoices.generateFromTimeEntries({
      clientId,
      timeEntryIds: [entry.id],
    });
    await api.invoices.update({ id: invoice.id, status: "sent" });
    const client = await api.clients.getById({ id: clientId });
    await api.clients.update({
      id: clientId,
      data: {
        name: client.name,
        roundingEnabled: true,
        roundingMinutes: 30,
        roundingMethod: "up",
        roundInvoiceHours: true,
      },
    });
    const updated = await api.clients.getById({ id: clientId });
    expect(updated.roundInvoiceHours).toBe(true);
    const after = await db.query.invoices.findFirst({
      where: eq(invoices.id, invoice.id),
    });
    expect(after?.amount).toBe("550.00");
    expect(await linesOf(invoice.id)).toMatchObject([
      { quantity: "1.10", amount: "550.00" },
    ]);
    // An update that does not mention the setting keeps it.
    await api.clients.update({ id: clientId, data: { name: "Nyt navn" } });
    const kept = await api.clients.getById({ id: clientId });
    expect(kept.roundInvoiceHours).toBe(true);
  });

  it.each([
    [false, "1.10", "550.00"],
    [true, "1.50", "750.00"],
  ])("recurring invoices follow the setting (%s)", async (on, qty, amount) => {
    const { acc, clientId } = await setup({
      ...halfHourUp,
      roundInvoiceHours: on,
    });
    await seedEntry(acc, { clientId });
    const [template] = await db
      .insert(recurringInvoices)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId,
        name: "Løbende tid",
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
    const invoice = await db.query.invoices.findFirst({
      where: eq(invoices.id, result.invoiceId),
    });
    expect(invoice?.amount).toBe(amount);
    expect(await linesOf(result.invoiceId)).toMatchObject([
      { quantity: qty, amount },
    ]);
  });

  it("job drafts and their preview follow the setting", async () => {
    const { acc, clientId, api } = await setup({
      ...halfHourUp,
      roundInvoiceHours: true,
    });
    const project = await seedProject(acc, clientId);
    await seedEntry(acc, { projectId: project.id });
    const input = {
      projectId: project.id,
      mode: "time_and_materials" as const,
    };
    const preview = await api.jobs.invoicing.preview(input);
    expect(preview.lines).toMatchObject([{ quantity: "1.50" }]);
    expect(preview.total).toBe(750);
    const draft = await api.jobs.invoicing.createDraft(input);
    expect(draft).toMatchObject({ total: 750 });
  });
});
