/**
 * Sending an invoice through REST and MCP must not email the client twice.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { rateLimiter } from "@/lib/utils/rate-limiter";
import {
  apiRequest,
  createApiKey,
  createClientRow,
  mcpTool,
} from "@/test/api-db";
import { POST as send } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";

const sendInvoiceEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/invoice", () => ({ sendInvoiceEmail }));
vi.mock("@/lib/invoice-pdf", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  renderInvoicePdfBuffer: async () => Buffer.from("pdf"),
}));

async function setup() {
  const account = await seedAccount();
  const key = await createApiKey(account);
  const clientId = await createClientRow(account, { email: "c@acme.example" });
  const [invoice] = await db
    .insert(invoices)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      clientId,
      invoiceNumber: `T-${crypto.randomUUID().slice(0, 8)}`,
      amount: "100.00",
      status: "draft",
      issueDate: new Date(),
      dueDate: new Date(),
    } as never)
    .returning({ id: invoices.id });
  return { account, key, id: invoice.id };
}

function restSend(key: string, id: string, body?: unknown) {
  return send(
    apiRequest(key, `/api/v1/invoices/${id}/send`, { method: "POST", body }),
    { params: Promise.resolve({ id }) },
  );
}

describe.skipIf(!enabled)("sending an invoice via the API", () => {
  beforeEach(() => {
    sendInvoiceEmail.mockReset();
  });

  it("sends once, then answers 409 until resend is asked for", async () => {
    const { key, id } = await setup();

    expect((await restSend(key, id)).status).toBe(200);
    const again = await restSend(key, id);
    expect(again.status).toBe(409);
    expect((await again.json()).error.message).toContain("resend");
    expect(sendInvoiceEmail).toHaveBeenCalledTimes(1);

    const mcp = await mcpTool(key, "send_invoice", { id });
    expect(mcp.isError).toBe(true);
    expect(mcp.text).toContain("resend");

    expect((await restSend(key, id, { resend: true })).status).toBe(200);
    expect(sendInvoiceEmail).toHaveBeenCalledTimes(2);
    expect(
      (await mcpTool(key, "send_invoice", { id, resend: true })).isError,
    ).toBe(false);
    expect(sendInvoiceEmail).toHaveBeenCalledTimes(3);
  });

  it("answers with the due date the client got", async () => {
    const { key, id } = await setup();
    const day = 86_400_000;
    const created = new Date(Date.now() - 2 * day);
    const draftDueDate = new Date(created.getTime() + 14 * day);
    await db
      .update(invoices)
      .set({
        createdAt: created,
        issueDate: created,
        dueDate: draftDueDate,
      })
      .where(eq(invoices.id, id));

    const { data } = await (await restSend(key, id)).json();

    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    // The draft was dated the day it was made, so both dates moved.
    expect(row.dueDate?.getTime()).toBeGreaterThan(draftDueDate.getTime());
    const dueDate = row.dueDate?.toISOString();
    expect(data).toEqual({ success: true, invoiceDueDate: dueDate });
    expect(sendInvoiceEmail).toHaveBeenCalledWith(
      expect.objectContaining({ dueDate }),
    );
    const mcp = await mcpTool(key, "send_invoice", { id, resend: true });
    expect(mcp.data).toEqual({ success: true, dueDate: dueDate?.slice(0, 10) });
  });

  it("sends one mail for two simultaneous calls", async () => {
    const { key, id } = await setup();
    sendInvoiceEmail.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 200)),
    );

    const results = await Promise.all([restSend(key, id), restSend(key, id)]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(sendInvoiceEmail).toHaveBeenCalledTimes(1);
  });

  it("can be retried after a failed send", async () => {
    const { key, id } = await setup();
    sendInvoiceEmail.mockRejectedValueOnce(new Error("mail provider down"));

    expect((await restSend(key, id)).status).toBe(500);
    expect((await restSend(key, id)).status).toBe(200);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect(row.status).toBe("sent");
  });

  it("limits all API sends to 60 an hour", async () => {
    const { account, key, id } = await setup();
    for (let i = 0; i < 60; i++) {
      await rateLimiter.check(
        `org:${account.orgId}:invoiceSend`,
        "invoiceSend",
      );
    }

    expect((await restSend(key, id)).status).toBe(429);
    expect(sendInvoiceEmail).not.toHaveBeenCalled();
  });

  it("rejects a body that is not valid JSON", async () => {
    const { key, id } = await setup();
    const request = apiRequest(key, `/api/v1/invoices/${id}/send`, {
      method: "POST",
      body: { resend: "yes" },
    });
    const res = await send(request, { params: Promise.resolve({ id }) });
    expect(res.status).toBe(400);
    expect(sendInvoiceEmail).not.toHaveBeenCalled();
  });
});
