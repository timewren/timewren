/**
 * "Invoice from time entries" in the REST API and in MCP, against a real
 * Postgres and the real routers: every eligible entry is invoiced, and the
 * dry run shows the invoice that would be made. Only the API key check is
 * replaced.
 */
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, invoices, timeEntries, users } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const auth = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/middleware", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/middleware")>()),
  authenticateApiKey: async () => ({
    context: {
      caller: auth.caller,
      scopes: ["*"],
      rateLimit: { limit: 100, remaining: 99, resetIn: 1000 },
    },
  }),
  requireScope: () => null,
}));

type ToolCb = (
  args: unknown,
  extra: unknown,
) => Promise<{ isError?: boolean; content: { text: string }[] }>;
const mcp = vi.hoisted(() => ({
  init: null as null | ((server: unknown) => void),
}));
vi.mock("mcp-handler", () => ({
  createMcpHandler: (init: (server: unknown) => void) => {
    mcp.init = init;
    return () => new Response();
  },
  withMcpAuth: (handler: unknown) => handler,
}));

const { POST } = await import("./route");
await import("../../mcp/route");

const enabled = process.env.TT_DB_TESTS === "1";

interface Result {
  ok: boolean;
  dryRun?: { entryCount: number; totalAmount: string; lineItems: unknown[] };
  hoursWithoutRate?: number;
  invoice?: { id: string; amount: string };
  lines?: { amount: string }[];
}

const tools = new Map<string, ToolCb>();
beforeAll(() => {
  mcp.init?.({
    registerTool: (name: string, _config: unknown, cb: ToolCb) =>
      tools.set(name, cb),
    registerResource: () => {},
    registerPrompt: () => {},
  });
});

async function viaRest(acc: Account, body: Record<string, unknown>) {
  auth.caller = webCaller(acc);
  const res = await POST(
    new NextRequest("http://localhost/api/v1/invoices/from-time-entries", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
  const { data } = await res.json();
  return {
    ok: res.ok,
    dryRun: data,
    hoursWithoutRate: data?.hoursWithoutRate,
    invoice: data?.invoice,
    lines: data?.lines,
  } as Result;
}

async function viaMcp(acc: Account, body: Record<string, unknown>) {
  const res = await (tools.get("invoice_from_time_entries") as ToolCb)(body, {
    http: {
      authInfo: {
        scopes: ["*"],
        extra: { userId: acc.userId, organizationId: acc.orgId },
      },
    },
  });
  if (res.isError) return { ok: false } as Result;
  const data = JSON.parse(res.content[0].text);
  return {
    ok: true,
    dryRun: data,
    hoursWithoutRate: data.hoursWithoutRate,
    invoice: data.invoice,
    lines: data.lines,
  };
}

async function seedClient(entries: Record<string, unknown>[]) {
  const acc = await seedAccount();
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
    } as never)
    .returning();
  const rows = await db
    .insert(timeEntries)
    .values(
      entries.map((over) => ({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId: client.id,
        description: "Arbejde",
        hours: "1",
        billableRate: "500",
        date: new Date("2026-12-01T00:00:00Z"),
        ...over,
      })) as never,
    )
    .returning({ id: timeEntries.id });
  return { acc, clientId: client.id, ids: rows.map((r) => r.id) };
}

describe.skipIf(!enabled).each([
  ["REST", viaRest],
  ["MCP", viaMcp],
])("invoice from time entries via %s", (_name, call) => {
  it("invoices all 130 open entries", async () => {
    const { acc, clientId } = await seedClient(
      Array.from({ length: 130 }, () => ({})),
    );
    const dry = await call(acc, { clientId, dryRun: true });
    expect(dry.dryRun).toMatchObject({
      entryCount: 130,
      totalAmount: "65000.00",
    });
    const real = await call(acc, { clientId });
    expect(real.lines).toHaveLength(130);
    expect(real.invoice?.amount).toBe("65000.00");
  });

  it("reports hours without a rate, but not an agreed rate of 0", async () => {
    const { acc, clientId } = await seedClient([
      { billableRate: null, hours: "3" },
      { billableRate: "0", hours: "2", date: new Date("2026-12-02T00:00:00Z") },
      { date: new Date("2026-12-03T00:00:00Z") },
    ]);
    const dry = await call(acc, { clientId, dryRun: true });
    expect(dry.dryRun).toMatchObject({
      totalAmount: "500.00",
      hoursWithoutRate: 3,
      lineItems: [
        { missingRate: true },
        { missingRate: false },
        { missingRate: false },
      ],
    });
    const real = await call(acc, { clientId });
    expect(real.hoursWithoutRate).toBe(3);
    expect(real.invoice?.amount).toBe("500.00");
  });

  it("skips prepaid, pending, non-billable and billed time", async () => {
    const { acc, clientId } = await seedClient([
      {},
      { isPrepaid: true },
      { approvalStatus: "pending" },
      { isBillable: false },
      { isBilled: true },
    ]);
    const dry = await call(acc, { clientId, dryRun: true });
    const real = await call(acc, { clientId });
    expect(dry.dryRun?.totalAmount).toBe("500.00");
    expect(real.invoice?.amount).toBe("500.00");
  });

  it("the dry run equals the invoice when time rounding is on", async () => {
    const { acc, clientId } = await seedClient([{ hours: "1.10" }]);
    await db
      .update(users)
      .set({
        roundingEnabled: true,
        roundingMinutes: 30,
        roundingMethod: "up",
      } as never)
      .where(eq(users.id, acc.userId));
    const dry = await call(acc, { clientId, dryRun: true });
    const real = await call(acc, { clientId });
    expect(real.ok).toBe(true);
    expect(dry.dryRun?.totalAmount).toBe(real.invoice?.amount);
    expect(real.invoice?.amount).toBe("550.00");
  });

  it("uses the rounded hours when the client is invoiced with them", async () => {
    const { acc, clientId } = await seedClient([{ hours: "1.10" }]);
    await db
      .update(clients)
      .set({
        roundingEnabled: true,
        roundingMinutes: 30,
        roundingMethod: "up",
        roundInvoiceHours: true,
      })
      .where(eq(clients.id, clientId));
    const dry = await call(acc, { clientId, dryRun: true });
    const real = await call(acc, { clientId });
    expect(dry.dryRun).toMatchObject({
      totalAmount: "750.00",
      lineItems: [{ hours: "1.50", amount: "750.00" }],
    });
    expect(real.invoice?.amount).toBe("750.00");
  });

  it("refuses the request when one of the given ids cannot be billed", async () => {
    const { acc, clientId, ids } = await seedClient([{}, { isBilled: true }]);
    for (const dryRun of [true, false]) {
      const res = await call(acc, { clientId, timeEntryIds: ids, dryRun });
      expect(res.ok).toBe(false);
    }
    expect(
      await db.select().from(invoices).where(eq(invoices.clientId, clientId)),
    ).toEqual([]);
    const one = await call(acc, { clientId, timeEntryIds: [ids[0]] });
    expect(one.invoice?.amount).toBe("500.00");
  });
});

it.skipIf(!enabled)(
  "a repeated call returns the same invoice and hours without a rate",
  async () => {
    const { acc, clientId } = await seedClient([
      { billableRate: null, hours: "3" },
      {},
    ]);
    const body = { clientId, idempotencyKey: `replay-${clientId}` };
    const first = await viaMcp(acc, body);
    const again = await viaMcp(acc, body);
    expect(first).toMatchObject({ ok: true, hoursWithoutRate: 3 });
    expect(again).toMatchObject({ ok: true, hoursWithoutRate: 3 });
    const read = await (tools.get("get_invoice") as ToolCb)(
      { id: first.invoice?.id },
      {
        http: {
          authInfo: {
            scopes: ["*"],
            extra: { userId: acc.userId, organizationId: acc.orgId },
          },
        },
      },
    );
    expect(JSON.parse(read.content[0].text).hoursWithoutRate).toBe(3);
    expect(
      await db.select().from(invoices).where(eq(invoices.clientId, clientId)),
    ).toHaveLength(1);
  },
);
