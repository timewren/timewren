/**
 * The invoice's due date does not follow its lines, so the answers show it.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { apiRequest, createApiKey, createClientRow } from "@/test/api-db";
import { DELETE, PATCH } from "./[lineId]/route";
import { POST } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";
const DUE = "2026-12-31T00:00:00.000Z";

describe.skipIf(!enabled)("the lines of a draft via the API", () => {
  it("answers with the due date, which stays the same", async () => {
    const account = await seedAccount();
    const key = await createApiKey(account);
    const [{ id }] = await db
      .insert(invoices)
      .values({
        userId: account.userId,
        organizationId: account.orgId,
        clientId: await createClientRow(account),
        invoiceNumber: `T-${crypto.randomUUID().slice(0, 8)}`,
        amount: "0.00",
        status: "draft",
        issueDate: new Date("2026-12-01T00:00:00Z"),
        dueDate: new Date(DUE),
      } as never)
      .returning({ id: invoices.id });
    const path = `/api/v1/invoices/${id}/lines`;

    const added = await POST(
      apiRequest(key, path, {
        method: "POST",
        body: { description: "Work", unitPrice: "100.00" },
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(added.status).toBe(201);
    const line = (await added.json()).data;
    expect(line).toMatchObject({
      invoiceId: id,
      amount: "100.00",
      invoiceDueDate: DUE,
    });

    const params = Promise.resolve({ id, lineId: line.id as string });
    const patch = async (body: object) => {
      const request = apiRequest(key, `${path}/${line.id}`, {
        method: "PATCH",
        body,
      });
      return (await (await PATCH(request, { params })).json()).data;
    };
    expect(await patch({ quantity: "2" })).toMatchObject({
      id: line.id,
      amount: "200.00",
      invoiceDueDate: DUE,
    });
    expect(await patch({})).toMatchObject({
      id: line.id,
      invoiceDueDate: DUE,
    });

    const removed = await DELETE(
      apiRequest(key, `${path}/${line.id}`, { method: "DELETE" }),
      { params },
    );
    expect((await removed.json()).data).toEqual({
      success: true,
      invoiceDueDate: DUE,
    });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect(row.dueDate?.toISOString()).toBe(DUE);
  });
});
