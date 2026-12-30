/**
 * Klippekort, invoices, tasks, projects and reports through MCP.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { GET as timeSummary } from "@/app/api/v1/reports/time-summary/route";
import { db } from "@/lib/db";
import {
  companyProfiles,
  invoices,
  prepaidPackages,
  tasks,
  timeEntries,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import {
  apiRequest,
  createApiKey,
  createClientRow,
  mcpTool,
} from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup() {
  const account = await seedAccount();
  await db
    .insert(companyProfiles)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      name: "Test ApS",
      cvrNumber: "12345678",
      email: "test@example.com",
      address: "Testvej 1",
      postalCode: "8000",
      city: "Aarhus",
    } as never)
    .onConflictDoNothing();
  const clientId = await createClientRow(account);
  return { account, clientId, key: await createApiKey(account) };
}

/** A member who may only see `clientIds` */
async function restricted(owner: Account, clientIds: string[]) {
  const member = await seedMember(owner, { role: "member", clientIds });
  return createApiKey({ userId: member.userId, orgId: owner.orgId });
}

describe.skipIf(!enabled)("klippekort tools", () => {
  async function withPackage() {
    const base = await setup();
    const created = await mcpTool(base.key, "create_prepaid_package", {
      clientId: base.clientId,
      name: "10 timer",
      totalHours: 10,
      hourlyRate: 800,
    });
    expect(created.isError).toBe(false);
    return { ...base, packageId: created.data.id as string };
  }
  const hoursOf = async (id: string) =>
    Number(
      (
        await db.query.prepaidPackages.findFirst({
          where: eq(prepaidPackages.id, id),
        })
      )?.remainingHours,
    );

  it("tops up once for the same key, also at the same time", async () => {
    const { key, packageId } = await withPackage();
    const args = { id: packageId, hours: 5, idempotencyKey: randomUUID() };
    await Promise.all([
      mcpTool(key, "top_up_prepaid_package", args),
      mcpTool(key, "top_up_prepaid_package", args),
    ]);
    const again = await mcpTool(key, "top_up_prepaid_package", args);
    expect(Number(again.data.remainingHours)).toBe(15);
    expect(await hoursOf(packageId)).toBe(15);

    await mcpTool(key, "top_up_prepaid_package", {
      ...args,
      idempotencyKey: randomUUID(),
    });
    expect(await hoursOf(packageId)).toBe(20);
  });

  it("refuses a key that was used on another klippekort", async () => {
    const { key, clientId, packageId } = await withPackage();
    const second = await mcpTool(key, "create_prepaid_package", {
      clientId,
      name: "Kort 2",
      totalHours: 10,
      hourlyRate: 800,
    });
    const args = { hours: 5, idempotencyKey: randomUUID() };
    await mcpTool(key, "top_up_prepaid_package", { ...args, id: packageId });
    const reused = await mcpTool(key, "top_up_prepaid_package", {
      ...args,
      id: second.data.id,
    });
    expect(reused.isError).toBe(true);
    expect(reused.text).toContain("idempotencyKey");
    expect(await hoursOf(packageId)).toBe(15);
    expect(await hoursOf(second.data.id)).toBe(10);
  });

  it("refuses a top-up without a key", async () => {
    const { key, packageId } = await withPackage();
    const result = await mcpTool(key, "top_up_prepaid_package", {
      id: packageId,
      hours: 5,
    });
    expect(result.isError).toBe(true);
    expect(await hoursOf(packageId)).toBe(10);
  });

  it("shows usage and forecast", async () => {
    const { key, clientId, packageId } = await withPackage();
    await mcpTool(key, "create_time_entry", {
      clientId,
      description: "Opsætning",
      hours: 2,
      date: new Date().toISOString().slice(0, 10),
      prepaid: "auto",
    });
    const { data } = await mcpTool(key, "klippekort_usage", { id: packageId });
    expect(Number(data.remainingHours)).toBe(8);
    expect(data.usage).toEqual([
      expect.objectContaining({ description: "Opsætning" }),
    ]);
    // Too new to say anything about when it runs out
    expect(data.forecast.expectedEmptyDate).toBeNull();
  });

  it("lists the latest entries by their own date, not when they were added", async () => {
    const { key, clientId, packageId } = await withPackage();
    for (const date of ["2026-12-20", "2026-10-01"]) {
      const created = await mcpTool(key, "create_time_entry", {
        clientId,
        description: `Arbejde ${date}`,
        hours: 1,
        date,
        prepaidPackageId: packageId,
      });
      expect(created.isError).toBe(false);
    }
    const { data } = await mcpTool(key, "klippekort_usage", {
      id: packageId,
      limit: 1,
    });
    expect(data.usageCount).toBe(2);
    expect(data.usage).toEqual([
      expect.objectContaining({ date: "2026-12-20" }),
    ]);
  });

  it("refuses a member without access to the client", async () => {
    const { account, clientId, packageId } = await withPackage();
    const other = await createClientRow(account, { name: "Andet" });
    const key = await restricted(account, [other]);
    const calls = await Promise.all([
      mcpTool(key, "top_up_prepaid_package", {
        id: packageId,
        hours: 5,
        idempotencyKey: randomUUID(),
      }),
      mcpTool(key, "create_prepaid_package", {
        clientId,
        name: "Nyt",
        totalHours: 1,
        hourlyRate: 1,
      }),
      mcpTool(key, "klippekort_usage", { id: packageId }),
      mcpTool(key, "create_invoice", {
        clientId,
        lines: [{ description: "x", quantity: 1, unitPrice: 1 }],
      }),
      mcpTool(key, "create_project", { clientId, name: "Projekt" }),
    ]);
    expect(calls.map((c) => c.isError)).toEqual(calls.map(() => true));
    expect(await hoursOf(packageId)).toBe(10);
  });
});

describe.skipIf(!enabled)("invoice tools", () => {
  const lines = [
    { description: "Fast pris", quantity: 1, unitPrice: 5000 },
    { description: "Rådgivning", quantity: 1.5, unitPrice: 850 },
  ];

  it("creates a draft with lines, once per key, and edits the lines", async () => {
    const { account, clientId, key } = await setup();
    const args = {
      clientId,
      lines,
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      idempotencyKey: randomUUID(),
    };
    const first = await mcpTool(key, "create_invoice", args);
    expect(first.text).toContain('"status":"draft"');
    expect(first.data).toMatchObject({ status: "draft", amount: "6275.00" });
    expect(first.data.lines).toHaveLength(2);
    expect((await mcpTool(key, "create_invoice", args)).data.id).toBe(
      first.data.id,
    );
    expect(
      await db.query.invoices.findMany({
        where: eq(invoices.userId, account.userId),
      }),
    ).toHaveLength(1);

    const added = await mcpTool(key, "add_invoice_line", {
      invoiceId: first.data.id,
      description: "Rabat",
      quantity: 1,
      unitPrice: -275,
    });
    expect(added.data).toMatchObject({
      amount: "6000.00",
      dueDate: "2026-12-31",
    });
    const removed = await mcpTool(key, "remove_invoice_line", {
      invoiceId: first.data.id,
      lineId: added.data.lines[0].id,
    });
    expect(removed.data).toMatchObject({
      amount: "1000.00",
      dueDate: "2026-12-31",
    });
  });

  it("refuses figures the invoice cannot show, so every line adds up", async () => {
    const { account, clientId, key } = await setup();
    const line = (quantity: number, unitPrice: number) => ({
      description: "Rådgivning",
      quantity,
      unitPrice,
    });
    for (const bad of [line(1.333, 900), line(1000, 0.125)]) {
      const result = await mcpTool(key, "create_invoice", {
        clientId,
        lines: [bad],
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("at most 2 decimals");
    }
    expect(
      await db.query.invoices.findMany({
        where: eq(invoices.userId, account.userId),
      }),
    ).toEqual([]);

    const { data } = await mcpTool(key, "create_invoice", {
      clientId,
      lines: [line(1.33, 900), line(0.07, 1.1)],
    });
    expect(data.lines).toEqual([
      expect.objectContaining({
        quantity: "1.33",
        unitPrice: "900.00",
        amount: "1197.00",
      }),
      expect.objectContaining({
        quantity: "0.07",
        unitPrice: "1.10",
        amount: "0.08",
      }),
    ]);
    const added = await mcpTool(key, "add_invoice_line", {
      invoiceId: data.id,
      ...line(1.333, 900),
    });
    expect(added.isError).toBe(true);
  });

  it("adds a line once per key, and only to the invoice it was used on", async () => {
    const { clientId, key } = await setup();
    const draft = async () =>
      (await mcpTool(key, "create_invoice", { clientId, lines })).data
        .id as string;
    const [first, second] = [await draft(), await draft()];
    const args = { ...lines[0], idempotencyKey: randomUUID() };
    await mcpTool(key, "add_invoice_line", { ...args, invoiceId: first });
    const again = await mcpTool(key, "add_invoice_line", {
      ...args,
      invoiceId: first,
    });
    expect(again.data.lines).toHaveLength(3);
    expect(again.data.amount).toBe("11275.00");
    const other = await mcpTool(key, "add_invoice_line", {
      ...args,
      invoiceId: second,
    });
    expect(other.isError).toBe(true);
    expect(
      (await mcpTool(key, "get_invoice", { id: second })).data.lines,
    ).toHaveLength(2);
  });

  it("does not replace an amount that has no lines", async () => {
    const { account, clientId, key } = await setup();
    const [row] = await db
      .insert(invoices)
      .values({
        invoiceNumber: `UDKAST-${randomUUID()}`,
        clientId,
        userId: account.userId,
        organizationId: account.orgId,
        amount: "9000.00",
        status: "draft",
        issueDate: new Date(),
        dueDate: new Date(),
      } as never)
      .returning({ id: invoices.id });
    const result = await mcpTool(key, "add_invoice_line", {
      invoiceId: row.id,
      description: "Lille",
      quantity: 1,
      unitPrice: 10,
    });
    expect(result.isError).toBe(true);
    expect(
      (await mcpTool(key, "get_invoice", { id: row.id })).data,
    ).toMatchObject({ amount: "9000.00", lines: [] });
  });

  it("marks a sent invoice paid, but not a draft or a paid one", async () => {
    const { clientId, key } = await setup();
    const { data } = await mcpTool(key, "create_invoice", { clientId, lines });
    const pay = (paidDate: string) =>
      mcpTool(key, "mark_invoice_paid", { id: data.id, paidDate });
    expect((await pay("2026-12-01")).isError).toBe(true);

    await db
      .update(invoices)
      .set({ status: "sent" })
      .where(eq(invoices.id, data.id));
    expect((await pay("2026-12-01")).data).toMatchObject({
      status: "paid",
      paidDate: "2026-12-01",
    });
    expect((await pay("2026-12-15")).isError).toBe(true);
    expect(
      (await mcpTool(key, "get_invoice", { id: data.id })).data.paidDate,
    ).toBe("2026-12-01");
  });

  it("only reaches invoices the member may see", async () => {
    const { account, clientId, key } = await setup();
    const { data } = await mcpTool(key, "create_invoice", { clientId, lines });
    const other = await createClientRow(account, { name: "Andet" });
    const member = await restricted(account, [other]);
    const stranger = (await setup()).key;
    for (const k of [member, stranger]) {
      const results = await Promise.all([
        mcpTool(k, "get_invoice", { id: data.id }),
        mcpTool(k, "mark_invoice_paid", { id: data.id }),
        mcpTool(k, "add_invoice_line", { invoiceId: data.id, ...lines[0] }),
        mcpTool(k, "remove_invoice_line", {
          invoiceId: data.id,
          lineId: data.lines[0].id,
        }),
      ]);
      expect(results.every((r) => r.isError)).toBe(true);
    }
    expect(
      (await mcpTool(key, "get_invoice", { id: data.id })).data.amount,
    ).toBe("6275.00");
  });
});

describe.skipIf(!enabled)("task and project tools", () => {
  it("creates, updates, completes and lists tasks", async () => {
    const { account, clientId, key } = await setup();
    const args = {
      title: "Ring til Acme",
      clientId,
      deadline: "2026-12-24",
      idempotencyKey: randomUUID(),
    };
    const task = (await mcpTool(key, "create_task", args)).data;
    expect((await mcpTool(key, "create_task", args)).data.id).toBe(task.id);
    expect(task).toMatchObject({ status: "backlog", deadline: "2026-12-24" });

    const updated = await mcpTool(key, "update_task", {
      id: task.id,
      status: "in_progress",
      deadline: null,
    });
    expect(updated.data).toMatchObject({
      title: "Ring til Acme",
      status: "in_progress",
      deadline: null,
      clientId,
    });

    await mcpTool(key, "complete_task", { id: task.id });
    const doneAt = async () =>
      (await db.query.tasks.findFirst({ where: eq(tasks.id, task.id) }))
        ?.completedAt;
    const first = await doneAt();
    expect(first).toBeInstanceOf(Date);
    await mcpTool(key, "complete_task", { id: task.id });
    expect(await doneAt()).toEqual(first);

    const list = await mcpTool(key, "list_tasks", { status: "done" });
    expect(list.structured.tasks).toEqual([
      expect.objectContaining({ id: task.id, clientName: "Acme" }),
    ]);
    expect(
      await db.query.tasks.findMany({
        where: eq(tasks.userId, account.userId),
      }),
    ).toHaveLength(1);
  });

  it("keeps a project's other fields when one changes", async () => {
    const { clientId, key } = await setup();
    const { data } = await mcpTool(key, "create_project", {
      name: "Website",
      clientId,
      hourlyRate: "900.00",
      budgetHours: "40.00",
    });
    const updated = await mcpTool(key, "update_project", {
      id: data.id,
      status: "completed",
    });
    expect(updated.data).toEqual({ ...data, status: "completed" });
  });

  it("sets, keeps and clears the project terms and invoice text", async () => {
    const { clientId, key } = await setup();
    const { data } = await mcpTool(key, "create_project", {
      name: "Opgave",
      clientId,
      paymentTermsDays: 45,
      invoiceNote: "Order 1001",
    });
    expect(data).toMatchObject({
      paymentTermsDays: 45,
      invoiceNote: "Order 1001",
    });
    const renamed = await mcpTool(key, "update_project", {
      id: data.id,
      name: "Opgave to",
    });
    expect(renamed.data).toEqual({ ...data, name: "Opgave to" });
    const cleared = await mcpTool(key, "update_project", {
      id: data.id,
      paymentTermsDays: null,
      invoiceNote: null,
    });
    expect(cleared.data).toEqual({
      ...renamed.data,
      paymentTermsDays: null,
      invoiceNote: null,
    });
  });
});

describe.skipIf(!enabled)("reports and deleting time", () => {
  it("gives the same totals as REST, and a CSV with the entries", async () => {
    const { clientId, key } = await setup();
    for (const [hours, date] of [
      [2, "2026-11-03"],
      [1.5, "2026-11-30"],
      [4, "2026-12-01"],
    ]) {
      await mcpTool(key, "create_time_entry", {
        clientId,
        description: `Arbejde ${date}`,
        hours,
        date,
      });
    }
    const range = { from: "2026-11-01", to: "2026-11-30" };
    const { data } = await mcpTool(key, "period_report", range);
    expect(data).toMatchObject({
      ...range,
      totalHours: "3.50",
      totalRevenue: "350.00",
      groups: [
        { id: clientId, name: "Acme", hours: "3.50", revenue: "350.00" },
      ],
    });
    const rest = await timeSummary(
      apiRequest(
        key,
        `/api/v1/reports/time-summary?from=${range.from}&to=${range.to}`,
      ),
    );
    const summary = (await rest.json()).data;
    expect(data.totalHours).toBe(summary.totalHours);
    expect(data.totalRevenue).toBe(summary.totalRevenue);

    const csv = await mcpTool(key, "export_time_report", range);
    expect(csv.text).toContain("Arbejde 2026-11-03");
    expect(csv.text).not.toContain("Arbejde 2026-12-01");
    expect(
      (await mcpTool(key, "period_report", { from: range.to, to: range.from }))
        .isError,
    ).toBe(true);
  });

  it("deletes an open entry but not a billed one", async () => {
    const { account, clientId, key } = await setup();
    const create = async () =>
      (
        await mcpTool(key, "create_time_entry", {
          clientId,
          description: "Fejl",
          hours: 1,
          date: "2026-12-01",
        })
      ).data.id as string;
    const [open, billed] = [await create(), await create()];
    await db
      .update(timeEntries)
      .set({ isBilled: true })
      .where(eq(timeEntries.id, billed));
    expect(
      (await mcpTool(key, "delete_time_entry", { id: open })).isError,
    ).toBe(false);
    expect(
      (await mcpTool(key, "delete_time_entry", { id: billed })).isError,
    ).toBe(true);
    const left = await db.query.timeEntries.findMany({
      where: and(eq(timeEntries.userId, account.userId)),
    });
    expect(left.map((e) => e.id)).toEqual([billed]);
  });
});
