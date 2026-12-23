/**
 * Valg, opfyldning og fornyelse af klippekort: hurtigt stop vælger samme kort
 * som web, et udløbet kort kan ikke fyldes op, og indstillinger og
 * tidsskabeloner følger med til det nye kort.
 */

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  recurringTimeTemplates,
  timeEntries,
  timerStates,
} from "@/lib/db/schema";
import { pickAutoDeductPackage } from "@/lib/prepaid/auto-select";
import { renewPackageInTx } from "@/lib/prepaid/renew-package";
import {
  type Account,
  deviceCaller,
  seedAccount,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const days = (n: number) => new Date(Date.now() + n * 86_400_000);

async function seedClient() {
  const acc = await seedAccount();
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kortkunde ApS",
    } as never)
    .returning();
  return { acc, clientId: client.id };
}

async function seedCard(
  acc: Account,
  clientId: string,
  hours: number,
  over: Record<string, unknown> = {},
) {
  const [card] = await db
    .insert(prepaidPackages)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      name: "Kort",
      totalHours: String(hours),
      usedHours: "0",
      remainingHours: String(hours),
      hourlyRate: "500",
      totalValue: String(hours * 500),
      purchaseDate: days(-15),
      ...over,
    } as never)
    .returning();
  return card;
}

async function remaining(id: string) {
  const card = await db.query.prepaidPackages.findFirst({
    where: eq(prepaidPackages.id, id),
  });
  return Number(card?.remainingHours);
}

/** Timer på kunden, startet for `hours` timer siden og stoppet i udvidelsen. */
async function quickStop(acc: Account, clientId: string, hours: number) {
  await db.delete(timerStates).where(eq(timerStates.userId, acc.userId));
  await db.insert(timerStates).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    isRunning: true,
    startTime: new Date(Date.now() - hours * 3_600_000),
    clientId,
    description: "Arbejde",
  } as never);
  const result = await deviceCaller("extension/2.9.0").extension.quickStop({
    token: acc.token,
    organizationId: acc.orgId,
    saveEntry: true,
  });
  const entry = await db.query.timeEntries.findFirst({
    where: eq(timeEntries.id, result.savedEntryId as string),
  });
  return entry;
}

describe.skipIf(!enabled)("valg af klippekort", () => {
  it("hurtigt stop vælger det ældste kort, som web", async () => {
    const { acc, clientId } = await seedClient();
    const older = await seedCard(acc, clientId, 10, {
      purchaseDate: days(-20),
    });
    await seedCard(acc, clientId, 10, { purchaseDate: days(-10) });

    const list = await webCaller(acc).prepaid.getActiveForClient({ clientId });
    expect(pickAutoDeductPackage(list)?.id).toBe(older.id);
    expect((await quickStop(acc, clientId, 1))?.prepaidPackageId).toBe(
      older.id,
    );
  });

  it("hurtigt stop bruger det kort, der kan dække timerne", async () => {
    const { acc, clientId } = await seedClient();
    const small = await seedCard(acc, clientId, 1, { expiryDate: days(5) });
    const big = await seedCard(acc, clientId, 10);
    const entry = await quickStop(acc, clientId, 3);
    expect(entry).toMatchObject({ isPrepaid: true, prepaidPackageId: big.id });
    expect(await remaining(big.id)).toBe(7);
    expect(await remaining(small.id)).toBe(1);
  });

  it("med kun et for lille kort gemmes tiden som fakturerbar", async () => {
    const { acc, clientId } = await seedClient();
    const small = await seedCard(acc, clientId, 1);
    const entry = await quickStop(acc, clientId, 3);
    expect(entry).toMatchObject({ isPrepaid: false, prepaidPackageId: null });
    expect(await remaining(small.id)).toBe(1);
  });
});

describe.skipIf(!enabled)("opfyldning og træk", () => {
  it("et udløbet kort skal have ny udløbsdato før opfyldning", async () => {
    const { acc, clientId } = await seedClient();
    const card = await seedCard(acc, clientId, 10, {
      usedHours: "10",
      remainingHours: "0",
      expiryDate: days(-1),
    });
    const api = webCaller(acc);
    await expect(
      api.prepaid.topUp({ packageId: card.id, hours: 10 }),
    ).rejects.toThrow(/udløbsdato/);
    expect(await remaining(card.id)).toBe(0);

    await db
      .update(prepaidPackages)
      .set({ expiryDate: days(30) })
      .where(eq(prepaidPackages.id, card.id));
    await api.prepaid.topUp({ packageId: card.id, hours: 10 });
    await api.time.create({
      clientId,
      description: "Arbejde",
      hours: 1,
      date: new Date().toISOString().slice(0, 10),
      prepaidPackageId: card.id,
    });
    expect(await remaining(card.id)).toBe(9);
  });

  it("en post trækkes kun én gang, også ved samtidige kald", async () => {
    const { acc, clientId } = await seedClient();
    const card = await seedCard(acc, clientId, 10);
    const [entry] = await db
      .insert(timeEntries)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId,
        description: "Arbejde",
        date: new Date(),
        hours: "2.00",
      } as never)
      .returning();
    const api = webCaller(acc).prepaid;
    const input = { packageId: card.id, timeEntryId: entry.id, hours: 2 };
    const results = await Promise.allSettled([
      api.deductHours(input),
      api.deductHours(input),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(api.deductHours(input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await remaining(card.id)).toBe(8);
  });
});

describe.skipIf(!enabled)("fornyelse", () => {
  it("indstillinger og tidsskabeloner følger med til det nye kort", async () => {
    const { acc, clientId } = await seedClient();
    const card = await seedCard(acc, clientId, 10, {
      autoDeduct: false,
      hiddenFromPortal: true,
      renewalInterval: "monthly",
      renewalBaseHours: "10",
      renewalNextAt: new Date(),
    });
    const [template] = await db
      .insert(recurringTimeTemplates)
      .values({
        name: "Ugentligt møde",
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId,
        prepaidPackageId: card.id,
        isPrepaid: true,
        description: "Møde",
        hours: "2.00",
      } as never)
      .returning();

    const { newPackageId } = await db.transaction((tx) =>
      renewPackageInTx(tx, card, new Date()),
    );
    const renewed = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, newPackageId),
    });
    expect(renewed).toMatchObject({
      autoDeduct: false,
      hiddenFromPortal: true,
    });
    const moved = await db.query.recurringTimeTemplates.findFirst({
      where: eq(recurringTimeTemplates.id, template.id),
    });
    expect(moved?.prepaidPackageId).toBe(newPackageId);
  });
});
