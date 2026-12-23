/**
 * The rate on a time entry is stamped when the work is registered. An edit
 * may only change it when the entry moves to another project, client or
 * (across a scheduled rate change) date, and then with the owner's rates.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  projects,
  scheduledRateChanges,
  timeEntries,
  users,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function setDefaultRate(acc: Account, rate: string) {
  await db
    .update(users)
    .set({ defaultHourlyRate: rate } as never)
    .where(eq(users.id, acc.userId));
}

async function seedClient(acc: Account, rate: string | null, name = "Kunde") {
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name,
      defaultHourlyRate: rate,
    } as never)
    .returning();
  return client.id;
}

async function seedProject(
  acc: Account,
  clientId: string | null,
  rate?: string,
) {
  const [project] = await db
    .insert(projects)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Projekt",
      clientId,
      hourlyRate: rate ?? null,
    } as never)
    .returning();
  return project.id;
}

async function seedEntry(
  acc: Account,
  over: { clientId?: string; projectId?: string; rate: string | null },
) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: over.clientId ?? null,
      projectId: over.projectId ?? null,
      description: "Arbejde",
      date: new Date("2026-11-03T00:00:00Z"),
      hours: "2.00",
      billableRate: over.rate,
      isBillable: true,
    } as never)
    .returning();
  return entry;
}

async function rateOf(id: string) {
  const row = await db.query.timeEntries.findFirst({
    where: eq(timeEntries.id, id),
  });
  return row?.billableRate;
}

/** What the web dialogs send: the whole entry, without a rate. */
function edit(
  acc: Account,
  entry: { id: string; clientId: string | null; projectId: string | null },
  over: Record<string, unknown> = {},
) {
  return webCaller(acc).time.update({
    id: entry.id,
    data: {
      projectId: entry.projectId ?? undefined,
      clientId: entry.clientId ?? undefined,
      description: "Rettet tekst",
      date: "2026-11-03",
      hours: 2,
      ...over,
    },
  });
}

describe.skipIf(!enabled)("the rate of an edited time entry", () => {
  it("keeps a manual rate when only the text changes", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "500");
    const entry = await seedEntry(acc, { clientId, rate: "1200" });
    await edit(acc, entry);
    expect(await rateOf(entry.id)).toBe("1200.00");
    await edit(acc, entry, { hours: 3 });
    expect(await rateOf(entry.id)).toBe("1200.00");
  });

  it("keeps the stamped rate after the client's rate was raised", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "650");
    const entry = await seedEntry(acc, { clientId, rate: "500" });
    await edit(acc, entry);
    expect(await rateOf(entry.id)).toBe("500.00");
  });

  it("does not read the project's own client as a change of client", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "650");
    const projectId = await seedProject(acc, clientId);
    const entry = await seedEntry(acc, { projectId, rate: "1200" });
    await edit(acc, { ...entry, clientId });
    expect(await rateOf(entry.id)).toBe("1200.00");
  });

  it("a manager's edit keeps the employee's rate, and a move uses it", async () => {
    const owner = await seedAccount();
    const employee = await seedMember(owner);
    await setDefaultRate(owner, "1500");
    await setDefaultRate(employee, "800");
    const from = await seedClient(owner, null, "A");
    const to = await seedClient(owner, null, "B");
    const entry = await seedEntry(employee, { clientId: from, rate: "700" });
    await edit(owner, entry);
    expect(await rateOf(entry.id)).toBe("700.00");
    await edit(owner, { ...entry, clientId: to });
    expect(await rateOf(entry.id)).toBe("800.00");
  });

  it("follows a new client or project, and a rate sent along wins", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "500", "A");
    const other = await seedClient(acc, "900", "B");
    const entry = await seedEntry(acc, { clientId, rate: "1200" });
    await edit(acc, { ...entry, clientId: other });
    expect(await rateOf(entry.id)).toBe("900.00");
    await edit(acc, { ...entry, clientId: other }, { billableRate: "950" });
    expect(await rateOf(entry.id)).toBe("950.00");
  });

  it("gives an entry without a rate the current one", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "500");
    const entry = await seedEntry(acc, { clientId, rate: null });
    await edit(acc, entry);
    expect(await rateOf(entry.id)).toBe("500.00");
  });

  it("a new date past a scheduled change gives that rate, except to a manual one", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "500");
    await db.insert(scheduledRateChanges).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      newRate: "600",
      effectiveDate: "2026-12-01",
    } as never);
    const stamped = await seedEntry(acc, { clientId, rate: "500" });
    const manual = await seedEntry(acc, { clientId, rate: "1200" });
    await edit(acc, stamped, { date: "2026-12-05" });
    await edit(acc, manual, { date: "2026-12-05" });
    expect(await rateOf(stamped.id)).toBe("600.00");
    expect(await rateOf(manual.id)).toBe("1200.00");
  });

  it("keeps the agreed overdraft rate the card just set", async () => {
    const acc = await seedAccount();
    const clientId = await seedClient(acc, "650");
    const [card] = await db
      .insert(prepaidPackages)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId,
        name: "Kort",
        totalHours: "1",
        remainingHours: "1",
        hourlyRate: "500",
        totalValue: "500",
        purchaseDate: new Date("2026-11-01"),
        overdraftPolicy: "invoice",
        overdraftRate: "900",
      } as never)
      .returning();
    const entry = await seedEntry(acc, { clientId, rate: "650" });
    await edit(acc, entry, { hours: 3, prepaidPackageId: card.id });
    expect(await rateOf(entry.id)).toBe("900.00");
    // REST and MCP send the stored rate along.
    const viaApi = await seedEntry(acc, { clientId, rate: "650" });
    await edit(acc, viaApi, {
      hours: 3,
      prepaidPackageId: card.id,
      billableRate: "650.00",
    });
    expect(await rateOf(viaApi.id)).toBe("900.00");
  });

  it("bulk move uses each owner's rate and leaves entries already there", async () => {
    const owner = await seedAccount();
    const employee = await seedMember(owner);
    await setDefaultRate(owner, "1500");
    await setDefaultRate(employee, "800");
    const projectId = await seedProject(owner, null);
    const theirs = await seedEntry(employee, { rate: "700" });
    const mine = await seedEntry(owner, { rate: "700" });
    const there = await seedEntry(employee, { projectId, rate: "1200" });
    await webCaller(owner).time.bulkMoveToProject({
      ids: [theirs.id, mine.id, there.id],
      projectId,
    });
    expect(await rateOf(theirs.id)).toBe("800.00");
    expect(await rateOf(mine.id)).toBe("1500.00");
    expect(await rateOf(there.id)).toBe("1200.00");
  });

  it("bulk removal and recalculation use each owner's rate", async () => {
    const owner = await seedAccount();
    const employee = await seedMember(owner);
    await setDefaultRate(owner, "1500");
    await setDefaultRate(employee, "800");
    const projectId = await seedProject(owner, null, "1000");
    const entry = await seedEntry(employee, { projectId, rate: "1000" });
    await webCaller(owner).time.bulkRemoveFromProject({ ids: [entry.id] });
    expect(await rateOf(entry.id)).toBe("800.00");

    const stale = await seedEntry(employee, { rate: "700" });
    await webCaller(owner).time.bulkRecalculateRates({ ids: [stale.id] });
    expect(await rateOf(stale.id)).toBe("800.00");
  });
});
