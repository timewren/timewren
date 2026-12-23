/**
 * Per-member client access in the invoice router, against a real Postgres: a
 * member restricted to one client can neither read nor change another
 * client's invoices and uninvoiced time.
 */
import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, invoiceLines, invoices, timeEntries } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("client access in the invoice router", () => {
  let owner: Account;
  let restricted: Account;
  let withoutClients: Account;
  let visible: { clientId: string; invoiceId: string };
  let hidden: {
    clientId: string;
    invoiceId: string;
    lineId: string;
    entryId: string;
  };

  async function seedClientWithDraft(name: string, amount: string) {
    const [client] = await db
      .insert(clients)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        name,
      } as never)
      .returning();
    const [invoice] = await db
      .insert(invoices)
      .values({
        invoiceNumber: `A-${name}`,
        clientId: client.id,
        userId: owner.userId,
        organizationId: owner.orgId,
        amount,
        status: "draft",
        issueDate: new Date("2026-12-01"),
      } as never)
      .returning();
    const [line] = await db
      .insert(invoiceLines)
      .values({
        invoiceId: invoice.id,
        description: "Rådgivning",
        quantity: "1",
        unitPrice: amount,
        amount,
      } as never)
      .returning();
    const [entry] = await db
      .insert(timeEntries)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        clientId: client.id,
        description: "Arbejde",
        hours: "1",
        billableRate: "1000",
        date: new Date("2026-12-01T00:00:00Z"),
      } as never)
      .returning();
    return {
      clientId: client.id,
      invoiceId: invoice.id,
      lineId: line.id,
      entryId: entry.id,
    };
  }

  beforeAll(async () => {
    owner = await seedAccount();
    await seedCompanyProfile(owner);
    visible = await seedClientWithDraft("Synlig", "1000.00");
    hidden = await seedClientWithDraft("Skjult", "7000.00");
    restricted = await seedMember(owner, { clientIds: [visible.clientId] });
    withoutClients = await seedMember(owner, { clientIds: [] });
  });

  const line = {
    description: "Ny",
    quantity: "1",
    unitPrice: "1.00",
    amount: "1.00",
  };
  type Api = ReturnType<typeof webCaller>["invoices"];
  const calls: [string, (api: Api) => Promise<unknown>][] = [
    [
      "getUninvoicedTimeEntries",
      (api) => api.getUninvoicedTimeEntries({ clientId: hidden.clientId }),
    ],
    [
      "create",
      (api) =>
        api.create({
          clientId: hidden.clientId,
          amount: "1.00",
          issueDate: "2026-12-22",
        }),
    ],
    ["update", (api) => api.update({ id: hidden.invoiceId, notes: "x" })],
    [
      "transition",
      (api) => api.transition({ id: hidden.invoiceId, newStatus: "sent" }),
    ],
    [
      "createLine",
      (api) => api.createLine({ invoiceId: hidden.invoiceId, ...line }),
    ],
    [
      "updateLine",
      (api) => api.updateLine({ id: hidden.lineId, amount: "1.00" }),
    ],
    ["deleteLine", (api) => api.deleteLine({ id: hidden.lineId })],
    [
      "updateLinesOrder",
      (api) =>
        api.updateLinesOrder({
          invoiceId: hidden.invoiceId,
          lines: [{ id: hidden.lineId, sortOrder: 5 }],
        }),
    ],
    [
      "saveLines",
      (api) =>
        api.saveLines({
          invoiceId: hidden.invoiceId,
          lines: [{ ...line, sortOrder: 0 }],
        }),
    ],
  ];

  it.each(calls)("%s refuses another client", async (_name, call) => {
    await expect(call(webCaller(restricted).invoices)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const row = await db.query.invoices.findFirst({
      where: eq(invoices.id, hidden.invoiceId),
      with: { lines: true },
    });
    expect(row).toMatchObject({
      status: "draft",
      amount: "7000.00",
      notes: null,
      lines: [{ id: hidden.lineId, sortOrder: 0 }],
    });
  });

  it("the summary and the statistics only cover visible clients", async () => {
    const summaryClients = async (acc: Account) =>
      (await webCaller(acc).invoices.getUninvoicedSummary())
        .map((s) => s.client.id)
        .sort();
    const stats = (acc: Account) => webCaller(acc).invoices.getStats();
    // Drafts are not invoiced yet, so the invoiced total needs issued ones.
    await db
      .update(invoices)
      .set({ status: "sent" })
      .where(inArray(invoices.id, [visible.invoiceId, hidden.invoiceId]));

    try {
      expect(await summaryClients(restricted)).toEqual([visible.clientId]);
      expect(await stats(restricted)).toMatchObject({
        total: 1,
        totalInvoiced: "1000.00",
      });

      expect(await summaryClients(withoutClients)).toEqual([]);
      expect(await stats(withoutClients)).toMatchObject({
        total: 0,
        totalInvoiced: "0.00",
      });

      expect(await summaryClients(owner)).toEqual(
        [visible.clientId, hidden.clientId].sort(),
      );
      expect(await stats(owner)).toMatchObject({
        total: 2,
        totalInvoiced: "8000.00",
      });
    } finally {
      await db
        .update(invoices)
        .set({ status: "draft" })
        .where(inArray(invoices.id, [visible.invoiceId, hidden.invoiceId]));
    }
  });

  it("the member can still change a visible client's draft", async () => {
    const api = webCaller(restricted).invoices;
    await api.createLine({ invoiceId: visible.invoiceId, ...line });
    const updated = await api.update({ id: visible.invoiceId, notes: "Tak" });
    expect(updated).toMatchObject({ amount: "1001.00", notes: "Tak" });
  });
});
