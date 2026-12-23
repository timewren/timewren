/**
 * Retried creates in REST and MCP, and batch logging.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { POST as createClient } from "@/app/api/v1/clients/route";
import { POST as createInvoice } from "@/app/api/v1/invoices/from-time-entries/route";
import { POST as createInvoiceDirect } from "@/app/api/v1/invoices/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as createTask } from "@/app/api/v1/tasks/route";
import { createdId } from "@/lib/api/idempotency";
import { db } from "@/lib/db";
import {
  clients,
  invoices,
  prepaidPackages,
  projects,
  tasks,
  timeEntries,
} from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import {
  apiRequest,
  createApiKey,
  createClientRow,
  mcpTool,
} from "@/test/api-db";
import { POST as createEntry } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup() {
  const account = await seedAccount();
  const key = await createApiKey(account);
  const clientId = await createClientRow(account);
  return { account, key, clientId };
}

const entriesOf = (clientId: string) =>
  db.select().from(timeEntries).where(eq(timeEntries.clientId, clientId));

function post(
  key: string,
  route: typeof createEntry,
  body: unknown,
  idempotencyKey?: string,
) {
  return route(
    apiRequest(key, "/api/v1/x", {
      body,
      headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {},
    }),
  );
}

describe.skipIf(!enabled)("Idempotency-Key in REST", () => {
  it("creates one time entry for a retried call, also when simultaneous", async () => {
    const { key, clientId } = await setup();
    const body = { clientId, description: "x", hours: 1, date: "2026-12-01" };

    const first = await post(key, createEntry, body, "retry-key-1");
    const second = await post(key, createEntry, body, "retry-key-1");
    expect([first.status, second.status]).toEqual([201, 201]);
    expect((await second.json()).data.id).toBe((await first.json()).data.id);
    expect(await entriesOf(clientId)).toHaveLength(1);

    const both = await Promise.all([
      post(key, createEntry, body, "retry-key-2"),
      post(key, createEntry, body, "retry-key-2"),
    ]);
    expect(both.map((r) => r.status).every((s) => s === 201 || s === 409)).toBe(
      true,
    );
    expect(await entriesOf(clientId)).toHaveLength(2);
  });

  it("behaves as before without a key, and keys are per user", async () => {
    const { key, clientId } = await setup();
    const other = await setup();
    const body = { clientId, description: "x", hours: 1, date: "2026-12-01" };

    await post(key, createEntry, body);
    await post(key, createEntry, body);
    expect(await entriesOf(clientId)).toHaveLength(2);

    await post(key, createEntry, body, "shared-key-1");
    await post(
      other.key,
      createEntry,
      { ...body, clientId: other.clientId },
      "shared-key-1",
    );
    expect(await entriesOf(other.clientId)).toHaveLength(1);
  });

  it("releases the key when the call is rejected, and checks its length", async () => {
    const { key, clientId } = await setup();
    const bad = { clientId, description: "x", hours: -1, date: "2026-12-01" };
    expect((await post(key, createEntry, bad, "fix-and-retry")).status).toBe(
      400,
    );
    const good = { ...bad, hours: 1 };
    expect((await post(key, createEntry, good, "fix-and-retry")).status).toBe(
      201,
    );
    expect((await post(key, createEntry, good, "short")).status).toBe(400);
    expect(await entriesOf(clientId)).toHaveLength(1);
  });

  it("covers clients, projects, tasks and invoices", async () => {
    const { account, key, clientId } = await setup();
    const twice = async (route: typeof createEntry, body: unknown) => {
      const a = await post(key, route, body, "create-once-1");
      const b = await post(key, route, body, "create-once-1");
      const [first, second] = [await a.json(), await b.json()];
      expect([a.status, b.status], JSON.stringify(first)).toEqual([201, 201]);
      expect(createdId(second.data)).toBe(createdId(first.data));
      expect(createdId(first.data)).toBeTruthy();
    };

    await twice(createClient, { name: "Once" });
    await twice(createProject, { name: "Once", clientId });
    await twice(createTask, { title: "Once" });
    await db.insert(timeEntries).values({
      userId: account.userId,
      organizationId: account.orgId,
      clientId,
      description: "Work",
      hours: "1.00",
      date: new Date("2026-12-01T00:00:00Z"),
      billableRate: "100.00",
      isBillable: true,
    } as never);
    await twice(createInvoice, { clientId });

    for (const [table, expected] of [
      [clients, 2],
      [projects, 1],
      [tasks, 1],
      [invoices, 1],
    ] as const) {
      const rows = await db
        .select()
        .from(table)
        .where(eq(table.userId, account.userId));
      expect(rows).toHaveLength(expected);
    }
    const a = await post(
      key,
      createInvoiceDirect,
      { clientId, amount: "10.00", issueDate: "2026-12-01" },
      "direct-invoice",
    );
    const b = await post(
      key,
      createInvoiceDirect,
      { clientId, amount: "10.00", issueDate: "2026-12-01" },
      "direct-invoice",
    );
    expect((await b.json()).data.id).toBe((await a.json()).data.id);
  });
});

describe.skipIf(!enabled)("MCP retries and batch logging", () => {
  const row = (clientId: string, over: object = {}) => ({
    clientId,
    description: "Work",
    hours: 1,
    date: "2026-12-01",
    ...over,
  });

  it("creates once for a repeated idempotencyKey", async () => {
    const { key, clientId } = await setup();
    const args = { ...row(clientId), idempotencyKey: "mcp-retry-1" };

    const first = await mcpTool(key, "create_time_entry", args);
    const second = await mcpTool(key, "create_time_entry", args);

    expect(second.data.id).toBe(first.data.id);
    expect(await entriesOf(clientId)).toHaveLength(1);

    const client = { name: "Once", idempotencyKey: "mcp-client-1" };
    const c1 = await mcpTool(key, "create_client", client);
    const c2 = await mcpTool(key, "create_client", client);
    expect(c2.data.id).toBe(c1.data.id);

    const invoice = { clientId, idempotencyKey: "mcp-invoice-1" };
    const i1 = await mcpTool(key, "invoice_from_time_entries", invoice);
    const i2 = await mcpTool(key, "invoice_from_time_entries", invoice);
    expect(i2.isError, i2.text).toBe(false);
    expect(createdId(i2.data)).toBe(createdId(i1.data));
    expect(createdId(i1.data)).toBeTruthy();
  });

  it("creates the good rows, explains the bad one and fills the gap on retry", async () => {
    const { key, clientId } = await setup();
    const entries = Array.from({ length: 50 }, (_, i) =>
      row(clientId, i === 6 ? { hours: -1 } : {}),
    );
    const args = { entries, idempotencyKey: "week-49-notes" };

    const preview = await mcpTool(key, "create_time_entries", {
      ...args,
      dryRun: true,
    });
    expect(preview.data.results[6]).toMatchObject({ row: 7, ok: false });
    expect(await entriesOf(clientId)).toHaveLength(0);

    const first = await mcpTool(key, "create_time_entries", args);
    expect(first.data).toMatchObject({ created: 49, failed: 1 });
    expect(first.data.results[6].error).toContain("hours");
    expect(await entriesOf(clientId)).toHaveLength(49);

    entries[6] = row(clientId);
    const second = await mcpTool(key, "create_time_entries", args);
    expect(second.data).toMatchObject({
      created: 1,
      alreadyExisted: 49,
      failed: 0,
    });
    expect(await entriesOf(clientId)).toHaveLength(50);
  });

  it("deducts klippekort as for single entries, once", async () => {
    const { account, key, clientId } = await setup();
    const [pkg] = await db
      .insert(prepaidPackages)
      .values({
        userId: account.userId,
        organizationId: account.orgId,
        clientId,
        name: "10 hours",
        totalHours: "10.00",
        usedHours: "0.00",
        remainingHours: "10.00",
        hourlyRate: "100.00",
        totalValue: "1000.00",
        purchaseDate: new Date(),
        isActive: true,
        autoDeduct: true,
      } as never)
      .returning({ id: prepaidPackages.id });
    const args = {
      entries: [row(clientId, { hours: 3, prepaid: "auto" })],
      idempotencyKey: "klip-batch-1",
    };

    await mcpTool(key, "create_time_entries", args);
    await mcpTool(key, "create_time_entries", args);

    const [after] = await db
      .select()
      .from(prepaidPackages)
      .where(eq(prepaidPackages.id, pkg.id));
    expect(Number(after.remainingHours)).toBe(7);
  });
});
