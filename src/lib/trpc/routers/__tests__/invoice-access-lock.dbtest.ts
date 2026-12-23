/**
 * Fakturaer: begrænset kundeadgang gælder også på skrivevejene, og en linje
 * må ikke ændres på en faktura, der bliver udstedt imens.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { invoiceLines, invoices } from "@/lib/db/schema";
import {
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedEntry, seedInvoice } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const denied = { code: "FORBIDDEN" };

async function seedLine(invoiceId: string) {
  const [line] = await db
    .insert(invoiceLines)
    .values({
      invoiceId,
      description: "Arbejde",
      quantity: "1.00",
      unitPrice: "1000.00",
      amount: "1000.00",
      sortOrder: 0,
    })
    .returning();
  return line;
}

describe.skipIf(!enabled)("fakturaer: begrænset kundeadgang", () => {
  it("et medlem uden kunden kan hverken læse grundlaget eller ændre fakturaen", async () => {
    const owner = await seedAccount();
    const own = await seedClient(owner);
    const other = await seedClient(owner, { name: "Skjult kunde" });
    const member = await seedMember(owner, { clientIds: [own.id] });
    const invoice = await seedInvoice(owner, other.id);
    const line = await seedLine(invoice.id);
    await seedEntry(owner, { clientId: other.id });
    const caller = webCaller(member).invoices;

    await expect(
      caller.updateLine({ id: line.id, unitPrice: "1.00" } as never),
    ).rejects.toMatchObject(denied);
    await expect(caller.deleteLine({ id: line.id })).rejects.toMatchObject(
      denied,
    );
    await expect(
      caller.transition({ id: invoice.id, newStatus: "sent" }),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.getUninvoicedTimeEntries({ clientId: other.id }),
    ).rejects.toMatchObject(denied);
    const summary = await caller.getUninvoicedSummary();
    expect(JSON.stringify(summary)).not.toContain(other.id);
    // Ejeren er ikke berørt
    await expect(
      webCaller(owner).invoices.getUninvoicedTimeEntries({
        clientId: other.id,
      }),
    ).resolves.toBeDefined();
  });
});

describe.skipIf(!enabled)("fakturaer: linjer under udstedelse", () => {
  const calls: [
    string,
    (
      api: ReturnType<typeof webCaller>["invoices"],
      ids: { invoiceId: string; lineId: string },
    ) => Promise<unknown>,
  ][] = [
    ["slettes", (api, { lineId }) => api.deleteLine({ id: lineId })],
    [
      "omsorteres",
      (api, { invoiceId, lineId }) =>
        api.updateLinesOrder({
          invoiceId,
          lines: [{ id: lineId, sortOrder: 5 }],
        }),
    ],
  ];

  it.each(calls)(
    "en linje kan ikke %s, når fakturaen udstedes imens",
    async (_name, call) => {
      const owner = await seedAccount();
      const client = await seedClient(owner);
      const invoice = await seedInvoice(owner, client.id);
      const line = await seedLine(invoice.id);

      let pending: Promise<unknown> = Promise.resolve();
      await db.transaction(async (tx) => {
        await tx
          .update(invoices)
          .set({ status: "sent" })
          .where(eq(invoices.id, invoice.id));
        pending = call(webCaller(owner).invoices, {
          invoiceId: invoice.id,
          lineId: line.id,
        }).then(
          () => "gemt",
          (e: { code?: string }) => e.code,
        );
        // Kaldet har læst fakturaen som kladde og venter nu på låsen
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
      expect(await pending).toBe("CONFLICT");
      const left = await db
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.id, line.id));
      expect(left).toMatchObject([{ sortOrder: 0 }]);
    },
  );
});
