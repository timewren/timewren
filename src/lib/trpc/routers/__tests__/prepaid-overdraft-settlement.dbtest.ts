/**
 * A prepaid card never owes hours while it has hours left, and hours owed at
 * a renewal follow the client to the new card until they are covered.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  prepaidUsage,
  timeEntries,
} from "@/lib/db/schema";
import { renewPackageInTx } from "@/lib/prepaid/renew-package";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";
import { deductHoursCore } from "../prepaid";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedCard(
  acc: Account,
  over: Partial<typeof prepaidPackages.$inferInsert> = {},
) {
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
      usedHours: "0",
      remainingHours: "10",
      hourlyRate: "500",
      totalValue: "5000",
      purchaseDate: new Date("2026-11-01T00:00:00Z"),
      overdraftPolicy: "allow",
      renewalInterval: "monthly",
      renewalBaseHours: "10",
      renewalNextAt: new Date("2026-12-01T00:00:00Z"),
      ...over,
    })
    .returning();
  return card;
}

type Card = Awaited<ReturnType<typeof seedCard>>;

async function work(acc: Account, card: Card, hours: number) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: card.clientId,
      description: "Arbejde",
      date: new Date("2026-11-03T00:00:00Z"),
      hours: hours.toFixed(2),
      isBillable: true,
    } as never)
    .returning();
  await db.transaction((tx) =>
    deductHoursCore(tx, acc.userId, acc.orgId, {
      packageId: card.id,
      hours,
      timeEntryId: entry.id,
      clientId: card.clientId,
    }),
  );
  return entry.id;
}

async function renew(id: string) {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(prepaidPackages)
      .where(eq(prepaidPackages.id, id))
      .for("update");
    const { newPackageId } = await renewPackageInTx(
      tx,
      locked,
      new Date("2026-12-01T00:00:00Z"),
    );
    return newPackageId;
  });
}

/** Hours left and owed. The usage rows must always explain the balance. */
async function balance(id: string) {
  const card = await db.query.prepaidPackages.findFirst({
    where: eq(prepaidPackages.id, id),
  });
  if (!card) throw new Error("card is missing");
  const usage = await db.query.prepaidUsage.findMany({
    where: eq(prepaidUsage.prepaidPackageId, id),
  });
  const covered = usage.reduce(
    (sum, u) => sum + Number(u.hoursUsed) - Number(u.overdraftHours),
    0,
  );
  expect(covered).toBeCloseTo(Number(card.usedHours), 2);
  expect(Number(card.usedHours) + Number(card.remainingHours)).toBeCloseTo(
    Number(card.totalHours),
    2,
  );
  return {
    left: Number(card.remainingHours),
    owed: Number(card.overdraftHours),
  };
}

function editHours(acc: Account, id: string, hours: number) {
  return webCaller(acc).time.quickUpdateHours({ id, hours } as never);
}

const remove = (acc: Account, id: string) =>
  webCaller(acc).time.delete({ id } as never);

describe.skipIf(!enabled)("overdrawn prepaid cards", () => {
  it("covers what the card owes when an entry is deleted", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const first = await work(acc, card, 8);
    const second = await work(acc, card, 5);
    expect(await balance(card.id)).toEqual({ left: 0, owed: 3 });
    await remove(acc, first);
    expect(await balance(card.id)).toEqual({ left: 5, owed: 0 });
    await remove(acc, second);
    expect(await balance(card.id)).toEqual({ left: 10, owed: 0 });
  });

  it("covers what the card owes from a top-up", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const entry = await work(acc, card, 13);
    const updated = await webCaller(acc).prepaid.topUp({
      packageId: card.id,
      hours: 10,
    });
    expect(Number(updated.remainingHours)).toBe(7);
    expect(await balance(card.id)).toEqual({ left: 7, owed: 0 });
    await remove(acc, entry);
    expect(await balance(card.id)).toEqual({ left: 20, owed: 0 });
  });

  it("covers what the card owes when its total is raised", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    await work(acc, card, 13);
    await webCaller(acc).prepaid.update({
      id: card.id,
      data: {
        name: "Kort",
        clientId: card.clientId,
        totalHours: 20,
        hourlyRate: 500,
        purchaseDate: "2026-11-01",
      },
    });
    expect(await balance(card.id)).toEqual({ left: 7, owed: 0 });
  });

  it("lets an edited entry use its own hours after the policy changed", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const first = await work(acc, card, 8);
    await work(acc, card, 5);
    await db
      .update(prepaidPackages)
      .set({ overdraftPolicy: "block" })
      .where(eq(prepaidPackages.id, card.id));
    await editHours(acc, first, 7);
    expect(await balance(card.id)).toEqual({ left: 0, owed: 2 });
    await editHours(acc, first, 4);
    expect(await balance(card.id)).toEqual({ left: 1, owed: 0 });
  });

  it("keeps owing what a new period cannot cover", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    await work(acc, card, 25);
    const second = await renew(card.id);
    expect(await balance(second)).toEqual({ left: 0, owed: 5 });
    const third = await renew(second);
    expect(await balance(third)).toEqual({ left: 5, owed: 0 });
  });

  it("returns settled hours to the new card when the entry is deleted", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const entry = await work(acc, card, 13);
    const next = await renew(card.id);
    expect(await balance(next)).toEqual({ left: 7, owed: 0 });
    await remove(acc, entry);
    expect(await balance(next)).toEqual({ left: 10, owed: 0 });
  });

  it("returns settled hours when another entry frees them", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const covered = await work(acc, card, 10);
    await work(acc, card, 3);
    const next = await renew(card.id);
    await remove(acc, covered);
    expect(await balance(next)).toEqual({ left: 10, owed: 0 });
    expect(await balance(card.id)).toEqual({ left: 7, owed: 0 });
  });

  it("returns hours through every renewal they were carried over", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const entry = await work(acc, card, 25);
    const second = await renew(card.id);
    const third = await renew(second);
    await remove(acc, entry);
    expect(await balance(third)).toEqual({ left: 10, owed: 0 });
    expect(await balance(second)).toEqual({ left: 10, owed: 0 });
  });

  it("charges the new card when an entry on the old one is edited", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc);
    const entry = await work(acc, card, 13);
    const next = await renew(card.id);
    await editHours(acc, entry, 12);
    expect(await balance(next)).toEqual({ left: 8, owed: 0 });
    expect(await balance(card.id)).toEqual({ left: 0, owed: 0 });
    await remove(acc, entry);
    expect(await balance(next)).toEqual({ left: 10, owed: 0 });
  });

  it("settles a card that has both before the rest is carried over", async () => {
    const acc = await seedAccount();
    const card = await seedCard(acc, {
      usedHours: "2",
      remainingHours: "8",
      overdraftHours: "3",
      renewalRollover: "none",
    });
    const next = await renew(card.id);
    const row = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, next),
    });
    expect(Number(row?.remainingHours)).toBe(10);
    expect(Number(row?.overdraftHours)).toBe(0);
  });
});
