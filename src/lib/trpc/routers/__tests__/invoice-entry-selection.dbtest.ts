/**
 * Which time entries an invoice may contain, against a real Postgres: the
 * lists, the summary and both ways of creating a draft follow the shared
 * "unbilled time" rule, and an entry never ends up on two invoices.
 */
import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  invoiceLines,
  invoices,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedClient(acc: Account, over: Record<string, unknown> = {}) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      ...over,
    } as never)
    .returning();
  return client;
}

async function seedEntry(acc: Account, over: Record<string, unknown> = {}) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      description: "Arbejde",
      hours: "1",
      billableRate: "1000",
      date: new Date("2026-12-01T00:00:00Z"),
      ...over,
    } as never)
    .returning();
  return entry;
}

const activeInvoices = (clientId: string) =>
  db
    .select()
    .from(invoices)
    .where(
      and(eq(invoices.clientId, clientId), ne(invoices.status, "deleted")),
    );

const linesOf = (invoiceId: string) =>
  db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));

const entryById = (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

async function setup() {
  const acc = await seedAccount();
  await seedCompanyProfile(acc);
  const client = await seedClient(acc);
  return { acc, client, api: webCaller(acc).invoices };
}

describe.skipIf(!enabled)("time entries offered for invoicing", () => {
  it("leaves non-billable time out of the list, the summary and the draft", async () => {
    const { acc, client, api } = await setup();
    const billable = await seedEntry(acc, { clientId: client.id });
    const free = await seedEntry(acc, {
      clientId: client.id,
      hours: "5",
      isBillable: false,
    });

    const list = await api.getUninvoicedTimeEntries({ clientId: client.id });
    expect(list.map((e) => e.id)).toEqual([billable.id]);
    const [summary] = await api.getUninvoicedSummary();
    expect(summary).toMatchObject({
      totalHours: 1,
      totalAmount: 1000,
      entryIds: [billable.id],
    });
    const preview = await api.previewFromTimeEntries({ clientId: client.id });
    expect(preview.totalAmount).toBe(1000);

    await expect(
      api.generateFromTimeEntries({
        clientId: client.id,
        timeEntryIds: [billable.id, free.id],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await activeInvoices(client.id)).toEqual([]);
  });

  it("offers an entry that has its client through the project only", async () => {
    const { acc, client, api } = await setup();
    const [project] = await db
      .insert(projects)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId: client.id,
        name: "Projekt",
      } as never)
      .returning();
    const entry = await seedEntry(acc, {
      clientId: null,
      projectId: project.id,
    });

    const list = await api.getUninvoicedTimeEntries({ clientId: client.id });
    expect(list.map((e) => e.id)).toEqual([entry.id]);
    const created = await api.generateFromTimeEntries({
      clientId: client.id,
      timeEntryIds: [entry.id],
    });
    expect(created.invoice.amount).toBe("1000.00");
  });

  it("offers neither time on an internal client nor demo time", async () => {
    const { acc, client, api } = await setup();
    const internal = await seedClient(acc, {
      name: "Intern",
      defaultBillable: false,
    });
    const demo = await seedClient(acc, { name: "Demo", isDemoData: true });
    await seedEntry(acc, { clientId: internal.id });
    await seedEntry(acc, { clientId: demo.id });
    await seedEntry(acc, { clientId: client.id, source: "demo" });

    expect(
      await api.getUninvoicedTimeEntries({ clientId: internal.id }),
    ).toEqual([]);
    expect(await api.getUninvoicedTimeEntries({ clientId: client.id })).toEqual(
      [],
    );
    expect(await api.getUninvoicedSummary()).toEqual([]);
  });
});

describe.skipIf(!enabled)("invoices.create with time entries", () => {
  const input = (clientId: string, amount: string, timeEntryIds: string[]) => ({
    clientId,
    amount,
    issueDate: "2026-12-22",
    timeEntryIds,
  });

  it("bills the entries and gives the invoice one line per entry", async () => {
    const { acc, client, api } = await setup();
    const a = await seedEntry(acc, { clientId: client.id, hours: "10" });
    const b = await seedEntry(acc, {
      clientId: client.id,
      hours: "0.5",
      date: new Date("2026-12-02T00:00:00Z"),
    });

    const invoice = await api.create(
      input(client.id, "10500.00", [b.id, a.id]),
    );

    expect(invoice.amount).toBe("10500.00");
    const lines = (await linesOf(invoice.id)).sort(
      (x, y) => x.sortOrder - y.sortOrder,
    );
    expect(lines.map((l) => [l.timeEntryId, l.amount])).toEqual([
      [a.id, "10000.00"],
      [b.id, "500.00"],
    ]);
    expect(await entryById(a.id)).toMatchObject({
      isBilled: true,
      invoiceId: invoice.id,
    });
    expect(await api.getUninvoicedTimeEntries({ clientId: client.id })).toEqual(
      [],
    );
  });

  it("refuses an entry that is already on another draft and creates nothing", async () => {
    const { acc, client, api } = await setup();
    const entry = await seedEntry(acc, { clientId: client.id });
    const first = await api.create(input(client.id, "1000.00", [entry.id]));

    await expect(
      api.create(input(client.id, "1000.00", [entry.id])),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect((await activeInvoices(client.id)).map((i) => i.id)).toEqual([
      first.id,
    ]);
  });

  it("two simultaneous invoices for the same entry give one", async () => {
    const { acc, client, api } = await setup();
    const entry = await seedEntry(acc, { clientId: client.id });
    const results = await Promise.allSettled([
      api.create(input(client.id, "1000.00", [entry.id])),
      api.create(input(client.id, "1000.00", [entry.id])),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await activeInvoices(client.id)).toHaveLength(1);
  });

  it("refuses non-billable time and another client's time", async () => {
    const { acc, client, api } = await setup();
    const other = await seedClient(acc, { name: "Anden kunde" });
    const free = await seedEntry(acc, {
      clientId: client.id,
      isBillable: false,
    });
    const foreign = await seedEntry(acc, { clientId: other.id });
    for (const id of [free.id, foreign.id]) {
      await expect(
        api.create(input(client.id, "1000.00", [id])),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await activeInvoices(client.id)).toEqual([]);
  });

  it("keeps a total the user typed, bills the entries and adds no lines", async () => {
    const { acc, client, api } = await setup();
    const entry = await seedEntry(acc, { clientId: client.id, hours: "10" });
    const invoice = await api.create(input(client.id, "9000.00", [entry.id]));
    expect(invoice.amount).toBe("9000.00");
    expect(await linesOf(invoice.id)).toEqual([]);
    expect((await entryById(entry.id))?.isBilled).toBe(true);
  });

  it("uses the sum of the rounded lines when the client summed unrounded amounts", async () => {
    const { acc, client, api } = await setup();
    // 3 × 0.33 h × 10.05 = 9.9495, but three lines of 3.32 are 9.96.
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const e = await seedEntry(acc, {
        clientId: client.id,
        hours: "0.33",
        billableRate: "10.05",
      });
      ids.push(e.id);
    }
    const invoice = await api.create(input(client.id, "9.95", ids));
    expect(invoice.amount).toBe("9.96");
    expect(await linesOf(invoice.id)).toHaveLength(3);
  });

  it("still creates an invoice without time entries", async () => {
    const { client, api } = await setup();
    const invoice = await api.create({
      clientId: client.id,
      amount: "750.00",
      issueDate: "2026-12-22",
    });
    expect(invoice.amount).toBe("750.00");
  });
});
