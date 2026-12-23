/**
 * Kostpriser er kun for administratorer. Klippekortets forbrug og listen over
 * ufaktureret tid viser kollegers poster, men aldrig deres kostpris.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  prepaidUsage,
  timeEntries,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedClient(owner: Account) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: owner.userId,
      organizationId: owner.orgId,
      name: "Kunde",
    } as never)
    .returning();
  return client.id;
}

async function seedEntry(by: Account, clientId: string) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: by.userId,
      organizationId: by.orgId,
      clientId,
      description: "Arbejde",
      notes: "intern note",
      hours: "2.00",
      date: new Date(),
      billableRate: "900.00",
      costRate: "411.00",
    } as never)
    .returning();
  return entry.id;
}

describe.runIf(enabled)("kollegers satser", () => {
  it("prepaid.getById viser forbruget uden kostpris", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const clientId = await seedClient(owner);
    const ownerEntry = await seedEntry(owner, clientId);
    const memberEntry = await seedEntry(member, clientId);
    const packageId = randomUUID();
    await db.insert(prepaidPackages).values({
      id: packageId,
      name: "Kort",
      clientId,
      userId: owner.userId,
      organizationId: owner.orgId,
      totalHours: "10.00",
      remainingHours: "6.00",
      hourlyRate: "900.00",
      totalValue: "9000.00",
      purchaseDate: new Date(),
    } as never);
    await db.insert(prepaidUsage).values(
      [ownerEntry, memberEntry].map((timeEntryId) => ({
        prepaidPackageId: packageId,
        timeEntryId,
        hoursUsed: "2.00",
        valueUsed: "1800.00",
      })) as never,
    );
    // Manuelt træk uden tidspost.
    await db.insert(prepaidUsage).values({
      prepaidPackageId: packageId,
      hoursUsed: "1.00",
      valueUsed: "900.00",
      description: "Manuelt",
    } as never);

    const usageFor = async (account: Account) => {
      const pkg = await webCaller(account).prepaid.getById({ id: packageId });
      expect(pkg.usageHistory).toHaveLength(3);
      expect(JSON.stringify(pkg)).not.toContain("costRate");
      const find = (id: string) =>
        pkg.usageHistory.find((u) => u.timeEntry?.id === id)?.timeEntry;
      return { owners: find(ownerEntry), members: find(memberEntry) };
    };

    const asMember = await usageFor(member);
    expect(asMember.owners).toMatchObject({
      description: "Arbejde",
      billableRate: null,
      notes: null,
    });
    expect(Number(asMember.members?.billableRate)).toBe(900);
    expect(asMember.members?.notes).toBe("intern note");

    const asOwner = await usageFor(owner);
    expect(Number(asOwner.members?.billableRate)).toBe(900);
    expect(asOwner.members?.notes).toBe("intern note");
  });

  it("invoices.getUninvoicedTimeEntries sender ikke kostprisen med", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const clientId = await seedClient(owner);
    await seedEntry(owner, clientId);

    const entries = await webCaller(member).invoices.getUninvoicedTimeEntries({
      clientId,
    });

    expect(entries).toHaveLength(1);
    // Fakturalinjen skal stadig bruge timeprisen.
    expect(Number(entries[0].billableRate)).toBe(900);
    expect(entries[0]).not.toHaveProperty("costRate");
  });
});
