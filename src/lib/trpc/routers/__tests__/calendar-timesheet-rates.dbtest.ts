/**
 * Poster fra kalenderen og timesheet-gitteret får samme sats som time.create
 * og kan ikke lægges på kunder, medlemmet ikke har adgang til. Uden sats blev
 * de faktureret til 0.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

// Tæller satsopslagene (src/lib/db/query-count.ts), før db-klienten indlæses
vi.hoisted(() => {
  process.env.TT_QUERY_COUNT = "1";
});

import { db } from "@/lib/db";
import { withQueryCount } from "@/lib/db/query-count";
import {
  activityTypes,
  calendarEvents,
  employeeProfiles,
  members,
  organizationModules,
  timeEntries,
  users,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedProject } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const denied = { code: "FORBIDDEN" };

const setRate = (account: Account) =>
  db
    .update(users)
    .set({ defaultHourlyRate: "700.00" })
    .where(eq(users.id, account.userId));

async function seedEvent(account: Account, hour: number) {
  const [event] = await db
    .insert(calendarEvents)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      title: "Møde",
      startTime: new Date(`2026-03-10T${hour}:00:00Z`),
      endTime: new Date(`2026-03-10T${hour + 1}:00:00Z`),
    } as never)
    .returning();
  return event;
}

const entriesOf = (account: Account) =>
  db.query.timeEntries.findMany({
    where: eq(timeEntries.userId, account.userId),
  });

describe.skipIf(!enabled)("sats på kalender- og timesheet-poster", () => {
  it("kalenderposter får satsen, enkeltvis og samlet", async () => {
    const owner = await seedAccount();
    await setRate(owner);
    const client = await seedClient(owner);
    const [one, two] = [await seedEvent(owner, 10), await seedEvent(owner, 12)];
    const caller = webCaller(owner).calendar;
    await caller.createTimeEntryFromEvent({
      eventId: one.id,
      clientId: client.id,
    });
    await caller.autoTrackEvents({ eventIds: [two.id], clientId: client.id });
    const rates = (await entriesOf(owner)).map((e) => e.billableRate);
    expect(rates).toEqual(["700.00", "700.00"]);
  });

  it("ikke-fakturerbare kalenderposter får ingen sats", async () => {
    const owner = await seedAccount();
    await setRate(owner);
    const internal = await seedClient(owner, { defaultBillable: false });
    const client = await seedClient(owner);
    const caller = webCaller(owner).calendar;
    await caller.createTimeEntryFromEvent({
      eventId: (await seedEvent(owner, 10)).id,
      clientId: client.id,
      isBillable: false,
    });
    await caller.autoTrackEvents({
      eventIds: [(await seedEvent(owner, 12)).id],
      clientId: internal.id,
    });
    expect(
      (await entriesOf(owner)).map((e) => [e.isBillable, e.billableRate]),
    ).toEqual([
      [false, null],
      [false, null],
    ]);
  });

  it("en aftale uden varighed bliver ikke til en post på 0 timer", async () => {
    const owner = await seedAccount();
    const client = await seedClient(owner);
    const event = await seedEvent(owner, 10);
    await db
      .update(calendarEvents)
      .set({ endTime: event.startTime })
      .where(eq(calendarEvents.id, event.id));
    await expect(
      webCaller(owner).calendar.createTimeEntryFromEvent({
        eventId: event.id,
        clientId: client.id,
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/varighed|duration/),
    });
    expect(await entriesOf(owner)).toEqual([]);
  });

  it("kalenderposter kan ikke lægges på en kunde uden adgang", async () => {
    const owner = await seedAccount();
    const own = await seedClient(owner);
    const other = await seedClient(owner);
    const member = await seedMember(owner, { clientIds: [own.id] });
    const event = await seedEvent(member, 10);
    const caller = webCaller(member).calendar;
    await expect(
      caller.createTimeEntryFromEvent({
        eventId: event.id,
        clientId: other.id,
      }),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.autoTrackEvents({ eventIds: [event.id], clientId: other.id }),
    ).rejects.toMatchObject(denied);
    // Heller ikke via et projekt på den skjulte kunde
    const mixed = {
      clientId: own.id,
      projectId: (await seedProject(owner, other.id)).id,
    };
    await expect(
      caller.createTimeEntryFromEvent({ eventId: event.id, ...mixed }),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.autoTrackEvents({ eventIds: [event.id], ...mixed }),
    ).rejects.toMatchObject(denied);
  });

  it("en fakturerbar timesheet-celle får satsen, og kundeadgangen gælder", async () => {
    const owner = await seedAccount();
    const own = await seedClient(owner);
    const other = await seedClient(owner);
    const project = await seedProject(owner, own.id);
    const hidden = await seedProject(owner, other.id);
    const member = await seedMember(owner, { clientIds: [own.id] });
    await setRate(member);
    await db.insert(organizationModules).values({
      organizationId: owner.orgId,
      moduleKey: "enterprise",
      isAvailable: true,
      isEnabled: true,
    });
    await db.insert(employeeProfiles).values({
      userId: member.userId,
      organizationId: owner.orgId,
      role: "member",
    } as never);
    const [activity] = await db
      .insert(activityTypes)
      .values({
        organizationId: owner.orgId,
        name: "Udvikling",
        defaultBillable: true,
      })
      .returning();
    const caller = webCaller(member).enterprise;
    const cell = { activityTypeId: activity.id, date: "2026-03-10", hours: 2 };
    await caller.setTimesheetCell({ ...cell, projectId: project.id });
    const [entry] = await entriesOf(member);
    expect(entry).toMatchObject({ isBillable: true, billableRate: "700.00" });
    await expect(
      caller.setTimesheetCell({ ...cell, projectId: hidden.id }),
    ).rejects.toMatchObject(denied);

    // En celle fra før satsen blev stemplet får den ved næste rettelse
    await db
      .update(timeEntries)
      .set({ billableRate: null })
      .where(eq(timeEntries.id, entry.id));
    await caller.setTimesheetCell({ ...cell, projectId: project.id, hours: 4 });
    expect((await entriesOf(member))[0]).toMatchObject({
      hours: "4.00",
      billableRate: "700.00",
    });

    await caller.copyTimesheetWeek({ weekStart: "2026-03-16" });
    const copied = (await entriesOf(member)).filter((e) => e.id !== entry.id);
    expect(copied.map((e) => e.billableRate)).toEqual(["700.00"]);
  });

  it("ikke-fakturerbare celler får ingen sats, og en uge slår satser op samlet", async () => {
    const owner = await seedAccount();
    const own = await seedClient(owner);
    const project = await seedProject(owner, own.id);
    const member = await seedMember(owner, { clientIds: [own.id] });
    await setRate(member);
    await db.insert(organizationModules).values({
      organizationId: owner.orgId,
      moduleKey: "enterprise",
      isAvailable: true,
      isEnabled: true,
    });
    await db.insert(employeeProfiles).values({
      userId: member.userId,
      organizationId: owner.orgId,
      role: "member",
    } as never);
    const [activity] = await db
      .insert(activityTypes)
      .values({
        organizationId: owner.orgId,
        name: "Udvikling",
        defaultBillable: true,
      })
      .returning();
    const [admin] = await db
      .insert(activityTypes)
      .values({
        organizationId: owner.orgId,
        name: "Administration",
        defaultBillable: false,
      })
      .returning();
    await db
      .update(members)
      .set({ costRate: "300.00" })
      .where(eq(members.userId, member.userId));
    const caller = webCaller(member).enterprise;
    const days = ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12"];
    for (const date of days) {
      await caller.setTimesheetCell({
        projectId: project.id,
        activityTypeId: activity.id,
        date,
        hours: 2,
      });
    }
    const internalCell = {
      projectId: project.id,
      activityTypeId: admin.id,
      date: "2026-03-13",
    };
    await caller.setTimesheetCell({ ...internalCell, hours: 1 });
    // Rettelsen må heller ikke give den en sats
    await caller.setTimesheetCell({ ...internalCell, hours: 3 });

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await withQueryCount("copy", () =>
      caller.copyTimesheetWeek({ weekStart: "2026-03-16" }),
    );
    const counted = log.mock.calls.map(String).find((l) => l.includes("copy"));
    log.mockRestore();
    expect(counted).toMatch(/scheduled_rate_changes=1\b/);

    const entries = await entriesOf(member);
    expect(entries).toHaveLength(10);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        billableRate: entry.activityTypeId === admin.id ? null : "700.00",
        isBillable: entry.activityTypeId !== admin.id,
        costRate: "300.00",
      });
    }
  });
});
