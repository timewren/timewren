/**
 * Linjens beløb regnes på serveren (antal × pris), fakturaens beløb er
 * linjernes sum, og linjer kan ikke ændres på en faktura, der udstedes.
 */

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, invoiceLines, invoices } from "@/lib/db/schema";
import { sumMoney } from "@/lib/format";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedDraft() {
  const acc = await seedAccount();
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
    } as never)
    .returning();
  return { acc, draftId: await newDraft(acc, client.id), clientId: client.id };
}

async function newDraft(acc: Account, clientId: string) {
  const [draft] = await db
    .insert(invoices)
    .values({
      invoiceNumber: `UDKAST-${Math.random().toString(36).slice(2, 10)}`,
      clientId,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount: "0",
      status: "draft",
      issueDate: new Date(),
    } as never)
    .returning();
  return draft.id;
}

async function stored(invoiceId: string) {
  const [invoice, lines] = await Promise.all([
    db.query.invoices.findFirst({ where: eq(invoices.id, invoiceId) }),
    db.query.invoiceLines.findMany({
      where: eq(invoiceLines.invoiceId, invoiceId),
    }),
  ]);
  return {
    amount: Number(invoice?.amount),
    status: invoice?.status,
    lines: lines.map((l) => Number(l.amount)),
    lineSum: sumMoney(lines.map((l) => l.amount)),
  };
}

describe.skipIf(!enabled)("fakturalinjers beløb", () => {
  it("klientens beløb bruges ikke, heller ikke ved rettelse og samlet gem", async () => {
    const { acc, draftId } = await seedDraft();
    const api = webCaller(acc).invoices;
    const wrong = { quantity: "2", unitPrice: "100", amount: "999" };
    const line = await api.createLine({
      invoiceId: draftId,
      description: "Linje",
      ...wrong,
    });
    expect(line.amount).toBe("200.00");
    expect(await stored(draftId)).toMatchObject({ amount: 200, lines: [200] });

    const updated = await api.updateLine({ id: line.id, quantity: "3" });
    expect(updated.amount).toBe("300.00");
    expect((await stored(draftId)).amount).toBe(300);

    await expect(
      api.updateLine({ id: line.id, amount: "999" }),
    ).rejects.toThrow(/antal/);

    await api.saveLines({
      invoiceId: draftId,
      lines: [{ id: line.id, description: "Linje", sortOrder: 0, ...wrong }],
    });
    expect(await stored(draftId)).toMatchObject({ amount: 200, lines: [200] });
  });

  it("antal og pris skal være tal", async () => {
    const { acc, draftId } = await seedDraft();
    await expect(
      webCaller(acc).invoices.createLine({
        invoiceId: draftId,
        description: "Linje",
        unitPrice: "abc",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("beløbet på en kladde med linjer kan ikke sættes direkte", async () => {
    const { acc, draftId, clientId } = await seedDraft();
    const api = webCaller(acc).invoices;
    await api.createLine({
      invoiceId: draftId,
      description: "Linje",
      unitPrice: "7000",
    });
    await expect(
      api.update({ id: draftId, amount: "1.00" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Uændret beløb sammen med andre felter er i orden.
    await api.update({ id: draftId, amount: "7000", notes: "Note" });
    expect((await stored(draftId)).amount).toBe(7000);

    const empty = await newDraft(acc, clientId);
    await api.update({ id: empty, amount: "1234.50" });
    expect((await stored(empty)).amount).toBe(1234.5);
  });

  it("en linje kan ikke lande på en faktura, der er ved at blive udstedt", async () => {
    const { acc, clientId } = await seedDraft();
    const api = webCaller(acc).invoices;
    for (let round = 0; round < 15; round++) {
      const id = await newDraft(acc, clientId);
      await api.createLine({
        invoiceId: id,
        description: "Første",
        unitPrice: "100",
      });
      const [issue, add] = await Promise.allSettled([
        api.update({ id, status: "sent" }),
        api.createLine({
          invoiceId: id,
          description: "Anden",
          unitPrice: "50",
        }),
      ]);
      const after = await stored(id);
      expect(issue.status).toBe("fulfilled");
      expect(after.status).toBe("sent");
      expect(after.amount).toBe(after.lineSum);
      expect(after.lines).toHaveLength(add.status === "fulfilled" ? 2 : 1);
    }
  });
});
