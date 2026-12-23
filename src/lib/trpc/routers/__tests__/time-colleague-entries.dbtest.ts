/**
 * Org-ejeren må rette kollegers poster. Sats, låse og indsigt skal følge den,
 * der har registreret tiden, ikke den der trykker på knappen.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  memberRates,
  members,
  projects,
  timeEntries,
  timeEntrySegments,
  timesheetWeeks,
  users,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = "2026-03-10";

async function seedTeam() {
  const owner = await seedAccount();
  const member = await seedMember(owner);
  await db
    .update(users)
    .set({ defaultHourlyRate: "1000.00" })
    .where(eq(users.id, owner.userId));
  await db
    .update(users)
    .set({ defaultHourlyRate: "400.00" })
    .where(eq(users.id, member.userId));
  const [client] = await db
    .insert(clients)
    .values({
      userId: owner.userId,
      organizationId: owner.orgId,
      name: "Kunde",
    } as never)
    .returning();
  const [project] = await db
    .insert(projects)
    .values({
      userId: owner.userId,
      organizationId: owner.orgId,
      clientId: client.id,
      name: "Projekt",
    } as never)
    .returning();
  return { owner, member, client, project };
}

async function seedEntry(
  account: Account,
  values: Partial<typeof timeEntries.$inferInsert> = {},
) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      description: "Arbejde",
      date: new Date(`${DAY}T00:00:00Z`),
      hours: "1.00",
      billableRate: "400.00",
      ...values,
    } as never)
    .returning();
  return entry;
}

const load = async (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

describe.skipIf(!enabled)("kollegers tidsposter", () => {
  it("redigering, flytning og genberegning bruger postejerens sats", async () => {
    const { owner, member, client, project } = await seedTeam();
    const caller = webCaller(owner).time;

    const edited = await seedEntry(member, { clientId: client.id });
    await caller.update({
      id: edited.id,
      data: {
        clientId: client.id,
        description: "Rettet",
        date: DAY,
        hours: 1,
      } as never,
    });
    expect((await load(edited.id))?.billableRate).toBe("400.00");

    const moved = await seedEntry(member, { clientId: client.id });
    await caller.bulkMoveToProject({
      ids: [moved.id],
      projectId: project.id,
    });
    expect((await load(moved.id))?.billableRate).toBe("400.00");

    await caller.bulkRemoveFromProject({ ids: [moved.id] });
    expect((await load(moved.id))?.billableRate).toBe("400.00");

    const own = await seedEntry(owner, { billableRate: "1.00" });
    await caller.bulkRecalculateRates({ ids: [moved.id, own.id] });
    expect((await load(moved.id))?.billableRate).toBe("400.00");
    expect((await load(own.id))?.billableRate).toBe("1000.00");
  });

  it("bulkDelete respekterer kollegaens låste uge", async () => {
    const { owner, member } = await seedTeam();
    const entry = await seedEntry(member);
    await db.insert(timesheetWeeks).values({
      userId: member.userId,
      organizationId: owner.orgId,
      weekStart: "2026-03-09",
      year: 2026,
      week: 11,
      status: "approved",
    } as never);
    await expect(
      webCaller(owner).time.bulkDelete({ ids: [entry.id] }),
    ).rejects.toThrow();
    expect(await load(entry.id)).toBeDefined();
  });

  it("et medlem kan ikke kopiere eller læse segmenter fra en kollegas post", async () => {
    const { owner, member } = await seedTeam();
    const entry = await seedEntry(owner);
    const caller = webCaller(member).time;
    await expect(caller.duplicate({ id: entry.id })).rejects.toThrow();
    await expect(
      caller.listSegments({ timeEntryId: entry.id }),
    ).rejects.toThrow();
  });

  it("et medlem får kun egne timer, også med scope team", async () => {
    const { owner, member } = await seedTeam();
    const today = new Date(
      `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
    );
    await seedEntry(owner, { date: today, hours: "5.00" });
    await seedEntry(member, { date: today, hours: "2.00" });
    expect(await webCaller(member).time.monthlyHours({ scope: "team" })).toBe(
      2,
    );
    expect(await webCaller(owner).time.monthlyHours({ scope: "team" })).toBe(7);
    // 5 t egen tid à 1000 + 2 t fra kollegaen à 400
    expect(await webCaller(owner).time.monthlyRevenue({ scope: "team" })).toBe(
      5800,
    );
  });

  it("nye timer i et segment genåbner godkendelsen, og negative timer afvises", async () => {
    const { owner } = await seedTeam();
    const start = new Date(`${DAY}T09:00:00Z`);
    const end = new Date(`${DAY}T10:00:00Z`);
    const entry = await seedEntry(owner, {
      startTime: start,
      endTime: end,
      approvalStatus: "approved",
      approvedAt: new Date(),
    });
    const [segment] = await db
      .insert(timeEntrySegments)
      .values({
        timeEntryId: entry.id,
        startTime: start,
        endTime: end,
        durationMinutes: 60,
      })
      .returning();
    const caller = webCaller(owner).time;
    await expect(
      caller.updateSegment({ id: segment.id, startTime: `${DAY}T12:00:00Z` }),
    ).rejects.toThrow();
    expect((await load(entry.id))?.hours).toBe("1.00");
    expect((await load(entry.id))?.approvalStatus).toBe("approved");

    await caller.createSegment({
      timeEntryId: entry.id,
      startTime: `${DAY}T11:00:00Z`,
      endTime: `${DAY}T19:00:00Z`,
    });
    const after = await load(entry.id);
    expect(after?.hours).toBe("9.00");
    expect(after?.approvalStatus).toBe("pending");
    expect(after?.approvedAt).toBeNull();
  });

  it("en note kan rettes på et gammelt segment uden gyldig varighed", async () => {
    const { owner } = await seedTeam();
    const at = new Date(`${DAY}T09:00:00Z`);
    const entry = await seedEntry(owner, { startTime: at, endTime: at });
    const [segment] = await db
      .insert(timeEntrySegments)
      .values({
        timeEntryId: entry.id,
        startTime: at,
        endTime: at,
        durationMinutes: 0,
      })
      .returning();
    const caller = webCaller(owner).time;
    const saved = await caller.updateSegment({ id: segment.id, notes: "Note" });
    expect(saved?.notes).toBe("Note");
    await expect(
      caller.updateSegment({ id: segment.id, endTime: `${DAY}T08:00:00Z` }),
    ).rejects.toThrow();
  });

  it("bulkUpdate af medlemssats retter den eksisterende række", async () => {
    const { owner, member, project } = await seedTeam();
    const membership = await db.query.members.findFirst({
      where: and(
        eq(members.userId, member.userId),
        eq(members.organizationId, owner.orgId),
      ),
    });
    const memberId = membership?.id ?? randomUUID();
    const caller = webCaller(owner).memberRates;
    for (const hourlyRate of ["500.00", "600.00"]) {
      await caller.bulkUpdate({
        memberIds: [memberId],
        projectId: project.id,
        hourlyRate,
      });
    }
    const rows = await db.query.memberRates.findMany({
      where: eq(memberRates.memberId, memberId),
    });
    expect(rows.map((r) => r.hourlyRate)).toEqual(["600.00"]);
  });

  it("samtidige rettelser af segmenter tæller alle med i postens timer", async () => {
    const { owner } = await seedTeam();
    const entry = await seedEntry(owner, { hours: "4.00" });
    const hours = [8, 10, 12, 14];
    const segments = await db
      .insert(timeEntrySegments)
      .values(
        hours.map((hour) => ({
          timeEntryId: entry.id,
          startTime: new Date(Date.UTC(2026, 2, 10, hour)),
          endTime: new Date(Date.UTC(2026, 2, 10, hour + 1)),
          durationMinutes: 60,
        })),
      )
      .returning();
    const caller = webCaller(owner).time;
    await Promise.all(
      segments.map((segment) =>
        caller.updateSegment({
          id: segment.id,
          endTime: new Date(
            segment.startTime.getTime() + 2 * 3_600_000,
          ).toISOString(),
        }),
      ),
    );
    expect((await load(entry.id))?.hours).toBe("8.00");
  });

  it("afrundingsbonussen tæller kun ens egne poster", async () => {
    const { owner, member, client } = await seedTeam();
    await db
      .update(clients)
      .set({ roundInvoiceHours: true })
      .where(eq(clients.id, client.id));
    await db
      .update(users)
      .set({
        roundingEnabled: true,
        roundingMinutes: 60,
        roundingMethod: "up",
      } as never)
      .where(eq(users.id, owner.userId));
    const date = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    const caller = webCaller(owner).time;
    const values = { date, clientId: client.id };
    await seedEntry(owner, { ...values, hours: "0.50" });
    await seedEntry(member, { ...values, hours: "0.25" });
    // 0,5 t afrundet op til 1 t à 1000
    expect(await caller.getRoundingBonus()).toMatchObject({
      thisMonth: 500,
      thisYear: 500,
    });
  });
});
