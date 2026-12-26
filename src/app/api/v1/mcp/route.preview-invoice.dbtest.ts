/**
 * preview_invoice: a read-only look at what the web app would invoice.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { POST as fromTimeEntries } from "@/app/api/v1/invoices/from-time-entries/route";
import { db } from "@/lib/db";
import {
  invoices,
  projects,
  subscriptions,
  timeEntries,
} from "@/lib/db/schema";
import {
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import {
  apiRequest,
  createApiKey,
  createClientRow,
  mcpTool,
} from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup(
  client: { roundInvoiceHours?: boolean } = {},
  extra: Record<string, unknown>[] = [],
) {
  const account = await seedAccount();
  const key = await createApiKey(account);
  const clientId = await createClientRow(account, {
    roundingEnabled: true,
    roundingMinutes: 30,
    roundingMethod: "up",
    ...client,
  });
  const [project] = await db
    .insert(projects)
    .values({
      name: "Website",
      userId: account.userId,
      organizationId: account.orgId,
      clientId,
    } as never)
    .returning({ id: projects.id });
  const entry = (values: Record<string, unknown>) => ({
    userId: account.userId,
    organizationId: account.orgId,
    clientId,
    description: "Work",
    hours: "1.10",
    date: new Date("2026-11-02T00:00:00Z"),
    billableRate: "100.00",
    isBillable: true,
    ...values,
  });
  await db
    .insert(timeEntries)
    .values([
      entry({}),
      entry({ clientId: null, projectId: project.id, hours: "2.00" }),
      entry({ isPrepaid: true, hours: "3.00" }),
      ...extra.map(entry),
    ] as never);
  return { account, key, clientId };
}

describe.skipIf(!enabled)("MCP preview_invoice", () => {
  it("lists what the web app would invoice and writes nothing", async () => {
    const { key, clientId } = await setup();

    const result = await mcpTool(key, "preview_invoice", { clientId });

    expect(result.isError).toBe(false);
    expect(result.data.entryCount).toBe(2);
    // Registered hours: the client has not turned rounding on for invoices
    expect(result.data.totalAmount).toBe("310.00");
    expect(result.data.timeEntryIds).toHaveLength(2);
    expect(result.data.lineItems[0]).toMatchObject({ rate: "100.00" });
    expect(
      await db.select().from(invoices).where(eq(invoices.clientId, clientId)),
    ).toHaveLength(0);
  });

  it("tells how many hours have no hourly rate", async () => {
    const { key, clientId } = await setup({}, [
      { billableRate: null, hours: "4.00" },
      { billableRate: "0.00", hours: "5.00" },
    ]);
    const { data } = await mcpTool(key, "preview_invoice", { clientId });
    expect(data).toMatchObject({ totalAmount: "310.00", hoursWithoutRate: 4 });
  });

  it.each([
    [false, ["1.10", "2.00"], "310.00"],
    [true, ["1.50", "2.00"], "350.00"],
  ])(
    "shows the draft's numbers with roundInvoiceHours %s",
    async (roundInvoiceHours, hours, total) => {
      const { account, key, clientId } = await setup({ roundInvoiceHours });
      const result = await mcpTool(key, "preview_invoice", { clientId });
      expect(
        result.data.lineItems.map((l: { hours: string }) => l.hours).sort(),
      ).toEqual(hours);
      expect(result.data.totalAmount).toBe(total);

      await webCaller(account).invoices.generateFromTimeEntries({
        clientId,
        timeEntryIds: result.data.timeEntryIds,
      });
      const [invoice] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.clientId, clientId));
      expect(invoice.amount).toBe(result.data.totalAmount);
    },
  );

  it("works on an expired account and for a read-only role", async () => {
    const { account, key, clientId } = await setup();
    const member = await seedMember(account, {
      readOnlyModules: ["invoices"],
    });
    const memberKey = await createApiKey(member);

    const asMember = await mcpTool(memberKey, "preview_invoice", { clientId });
    expect(asMember.text).not.toContain("Forbidden");
    expect(asMember.isError).toBe(false);

    await db
      .update(subscriptions)
      .set({
        status: "expired",
        planTier: "solo",
        trialEndsAt: new Date(Date.now() - 86_400_000),
      } as never)
      .where(eq(subscriptions.userId, account.userId));

    expect((await mcpTool(key, "preview_invoice", { clientId })).isError).toBe(
      false,
    );
    expect(
      (await mcpTool(key, "invoice_from_time_entries", { clientId })).isError,
    ).toBe(true);
  });

  it("needs the invoices:read scope", async () => {
    const { account, clientId } = await setup();
    const key = await createApiKey(account, ["time:read"]);

    const result = await mcpTool(key, "preview_invoice", { clientId });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("invoices:read");
  });

  it.each([
    ["an empty list", () => []],
    ["an id it cannot invoice", () => [crypto.randomUUID()]],
  ])("invoice_from_time_entries refuses %s", async (_name, ids) => {
    const { key, clientId } = await setup();
    const preview = await mcpTool(key, "preview_invoice", { clientId });

    for (const dryRun of [true, false]) {
      const result = await mcpTool(key, "invoice_from_time_entries", {
        clientId,
        timeEntryIds: ids(),
        dryRun,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("timeEntryIds");
    }
    expect(
      await db.select().from(invoices).where(eq(invoices.clientId, clientId)),
    ).toHaveLength(0);

    // The preview's own ids, project-only entries included, give its total
    const fromPreview = await mcpTool(key, "invoice_from_time_entries", {
      clientId,
      timeEntryIds: preview.data.timeEntryIds,
    });
    expect(fromPreview.isError).toBe(false);
    expect(
      await db.select().from(invoices).where(eq(invoices.clientId, clientId)),
    ).toMatchObject([{ amount: preview.data.totalAmount }]);
  });

  it("REST from-time-entries refuses an empty list", async () => {
    const { key, clientId } = await setup();
    // Without this, creating fails on the klippekort entry whatever the list is
    await db
      .delete(timeEntries)
      .where(
        and(
          eq(timeEntries.clientId, clientId),
          eq(timeEntries.isPrepaid, true),
        ),
      );

    const res = await fromTimeEntries(
      apiRequest(key, "/api/v1/invoices/from-time-entries", {
        body: { clientId, timeEntryIds: [] },
      }),
    );

    expect(res.status).toBe(400);
    expect(
      await db.select().from(invoices).where(eq(invoices.clientId, clientId)),
    ).toHaveLength(0);
  });
});
