/**
 * A renewed or duplicated prepaid card behaves like the card it came from:
 * how it deducts, what it does when empty and whether the client sees it.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, prepaidPackages } from "@/lib/db/schema";
import { renewPackageInTx } from "@/lib/prepaid/renew-package";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

/** Every value differs from the column's default. */
const settings = {
  autoDeduct: false,
  hiddenFromPortal: true,
  overdraftPolicy: "invoice",
  overdraftRate: "900.00",
  clipSizeMinutes: 15,
  description: "Aftalt med kunden",
};

async function seedCard(acc: Account) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde",
    } as never)
    .returning();
  const [card] = await db
    .insert(prepaidPackages)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: client.id,
      name: "Kort",
      totalHours: "10",
      remainingHours: "10",
      hourlyRate: "500",
      totalValue: "5000",
      purchaseDate: new Date("2026-11-01T00:00:00Z"),
      renewalInterval: "monthly",
      renewalNextAt: new Date("2026-12-01T00:00:00Z"),
      ...settings,
    })
    .returning();
  return card;
}

const read = (id: string) =>
  db.query.prepaidPackages.findFirst({ where: eq(prepaidPackages.id, id) });

describe.skipIf(!enabled)("settings on a new card made from an old one", () => {
  it("a renewal keeps them", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const { newPackageId } = await db.transaction((tx) =>
      renewPackageInTx(tx, card, new Date("2026-12-01T00:00:00Z")),
    );
    expect(await read(newPackageId)).toMatchObject(settings);
  });

  it("a duplicate keeps them", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const copy = await webCaller(acc).prepaid.duplicate({ id: card.id });
    expect(await read(copy.id)).toMatchObject(settings);
  });
});
