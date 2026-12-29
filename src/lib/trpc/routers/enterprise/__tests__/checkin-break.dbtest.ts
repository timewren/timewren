/**
 * Check-in and check-out at the same time as each other and as other changes
 * to the day, and a check-out whose unpaid break uses up an earlier entry.
 * Some databases refuse entries of 0 hours (check_positive_hours in
 * docs/legacy-migrations), and a new test database does not, so the stored
 * hours are checked here.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  absenceRequests,
  absenceTypes,
  checkIns,
  desktopSyncTombstones,
  employeeProfiles,
  flexEntries,
  orgAuditLogs,
  organizationModules,
  organizations,
  orgPeriodLocks,
  prepaidPackages,
  prepaidUsage,
  timeEntries,
  workPlanAssignments,
  workPlans,
  workPlanVersions,
} from "@/lib/db/schema";
import {
  seedClient,
  seedEntry,
  seedPackage,
  seedProject,
} from "@/lib/trpc/routers/__tests__/db-seed";
import { withFailingAudit } from "@/lib/trpc/routers/__tests__/failing-audit";
import { untilWaiting } from "@/lib/trpc/routers/__tests__/until-waiting";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const NOW = new Date("2026-12-01T14:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

/** A finished check-in with its entry, as an earlier check-out left it. */
async function seedSession(
  account: Account,
  from: number,
  to: number,
  hours: string,
  values: Partial<typeof timeEntries.$inferInsert> = {},
) {
  const entry = await seedEntry(account, {
    description: "Fremmøde",
    date: new Date("2026-12-01T00:00:00Z"),
    startTime: hoursAgo(from),
    endTime: hoursAgo(to),
    hours,
    isBillable: false,
    source: "checkin",
    ...values,
  });
  const [checkIn] = await db
    .insert(checkIns)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      checkedInAt: hoursAgo(from),
      checkedOutAt: hoursAgo(to),
      timeEntryId: entry.id,
    })
    .returning();
  return { entry, checkIn };
}

async function checkInAt(account: Account, checkedInAt: Date) {
  const [row] = await db
    .insert(checkIns)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      checkedInAt,
    })
    .returning();
  return row;
}

/** Hours per entry, after the check some databases make. */
async function storedHours(account: Account) {
  const rows = await db.query.timeEntries.findMany({
    where: eq(timeEntries.userId, account.userId),
  });
  for (const row of rows) expect(Number(row.hours)).toBeGreaterThan(0);
  return Object.fromEntries(rows.map((row) => [row.id, Number(row.hours)]));
}

type Gate = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs `first` until it waits for what `hold` locks, then `second` until it
 * waits as well, and lets both finish.
 */
async function inLine(
  hold: (gate: Gate) => PromiseLike<unknown>,
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
  look: {
    firstWaits?: (gate: Gate) => Promise<unknown>;
    bothWait?: (gate: Gate) => Promise<unknown>;
  } = {},
) {
  // Shows the error of a call that ends early, not just that none waited.
  const mustWait = (run: Promise<unknown>) =>
    run.then(() => {
      throw new Error("Finished without waiting for the lock");
    });
  const { both } = await db.transaction(async (gate) => {
    await hold(gate);
    const one = first();
    await Promise.race([untilWaiting(gate), mustWait(one)]);
    await look.firstWaits?.(gate);
    const two = second();
    const both = Promise.allSettled([one, two]);
    await Promise.race([untilWaiting(gate, 2), mustWait(one), mustWait(two)]);
    await look.bothWait?.(gate);
    return { both };
  });
  return both;
}

/**
 * In line for the row of the organization: the first log row, new entry or
 * new check-in has to wait for it. An open check-in must be locked by then.
 */
function inOrder(
  account: Account,
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
) {
  return inLine(
    (gate) =>
      gate
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, account.orgId))
        .for("update"),
    first,
    second,
    {
      firstWaits: async (gate) => {
        const free = await gate
          .select({ id: checkIns.id })
          .from(checkIns)
          .where(
            and(
              eq(checkIns.organizationId, account.orgId),
              isNull(checkIns.checkedOutAt),
            ),
          )
          .for("update", { skipLocked: true });
        if (free.length > 0)
          throw new Error("Waited before locking the check-in");
      },
    },
  );
}

const loadCheckIn = (id: string) =>
  db.query.checkIns.findFirst({ where: eq(checkIns.id, id) });

describe.skipIf(!enabled)("check-in and check-out", () => {
  let account: Account;

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    account = await seedAccount();
    // Any row turns off the modules without one, so prepaid cards need theirs.
    await db.insert(organizationModules).values(
      ["enterprise", "klippekort"].map((moduleKey) => ({
        id: randomUUID(),
        organizationId: account.orgId,
        moduleKey,
        isAvailable: true,
        isEnabled: true,
      })) as never,
    );
    // Otherwise the first call makes it, and waits before it locks anything.
    await db.insert(employeeProfiles).values({
      userId: account.userId,
      organizationId: account.orgId,
      role: "admin",
    });
    await db
      .update(organizations)
      .set({ breakMinutesPerDay: 30, breakPolicy: "unpaid_excluded" })
      .where(eq(organizations.id, account.orgId));
  });
  afterEach(() => vi.useRealTimers());

  // 5.7 + 0.2 + 0.2 hours of attendance: the last check-out passes 6 hours,
  // so 0.5 hours come off, 0.2 of them from the last session itself.

  it("removes the entry the break uses up, and takes one break in all", async () => {
    // Entries are locked by falling id, so the long one first. The break
    // must still come off the latest one first.
    const [low, high] = [randomUUID(), randomUUID()].sort();
    const long = await seedSession(account, 7, 1.3, "5.70", { id: high });
    const short = await seedSession(account, 1, 0.8, "0.20", { id: low });
    const open = await checkInAt(account, hoursAgo(0.2));
    const { enterprise } = webCaller(account);

    await enterprise.checkOut();

    expect(await storedHours(account)).toEqual({ [long.entry.id]: 5.6 });
    expect(await loadCheckIn(open.id)).toMatchObject({
      checkedOutAt: NOW,
      timeEntryId: null,
    });
    expect(await loadCheckIn(long.checkIn.id)).toEqual(long.checkIn);
    expect(await loadCheckIn(short.checkIn.id)).toEqual({
      ...short.checkIn,
      timeEntryId: null,
    });

    const log = await db.query.orgAuditLogs.findMany({
      where: eq(orgAuditLogs.organizationId, account.orgId),
    });
    expect(log).toHaveLength(2);
    expect(log.find((r) => r.action === "time_entry_deleted")).toMatchObject({
      actorId: account.userId,
      metadata: {
        entryId: short.entry.id,
        hours: 0.2,
        reason: "break_deduction",
      },
    });
    expect(log.find((r) => r.action === "time_entry_updated")).toMatchObject({
      metadata: {
        entryId: long.entry.id,
        diff: { hours: { from: 5.7, to: 5.6 } },
      },
    });
    const tombstones = await db.query.desktopSyncTombstones.findMany({
      where: eq(desktopSyncTombstones.userId, account.userId),
    });
    expect(tombstones.map((t) => t.entityId)).toEqual([short.entry.id]);

    // The break has been taken, so the next session counts in full.
    await checkInAt(account, NOW);
    vi.setSystemTime(new Date(NOW.getTime() + 3_600_000));
    const next = await enterprise.checkOut();
    expect(await storedHours(account)).toEqual({
      [long.entry.id]: 5.6,
      [next.timeEntryId as string]: 1,
    });
  });

  it("closes a check-in that is too old for a time entry, and records no hours", async () => {
    const earlier = await seedSession(account, 1012, 1004, "7.50", {
      date: new Date("2026-10-20T00:00:00Z"),
    });
    const open = await checkInAt(account, hoursAgo(1003));

    const result = await webCaller(account).enterprise.checkOut();

    expect(result).toMatchObject({
      id: open.id,
      hours: 0,
      breakDeductedHours: 0,
      hoursNotRecorded: true,
    });
    expect(await loadCheckIn(open.id)).toMatchObject({
      checkedOutAt: NOW,
      timeEntryId: null,
    });
    expect(await storedHours(account)).toEqual({ [earlier.entry.id]: 7.5 });
    // They can check in again.
    await webCaller(account).enterprise.checkIn();
  });

  it("closes such a check-in in a locked month as well", async () => {
    const open = await checkInAt(account, hoursAgo(1003));
    await db.insert(orgPeriodLocks).values({
      organizationId: account.orgId,
      lockedBefore: new Date("2026-11-01T00:00:00Z"),
      lockedByUserId: account.userId,
    });

    const result = await webCaller(account).enterprise.checkOut();

    expect(result.hoursNotRecorded).toBe(true);
    expect((await loadCheckIn(open.id))?.checkedOutAt).toEqual(NOW);
    expect(await storedHours(account)).toEqual({});
  });

  it("records the most hours a time entry can hold", async () => {
    await checkInAt(account, hoursAgo(999.99));

    const result = await webCaller(account).enterprise.checkOut();

    expect(result.hoursNotRecorded).toBe(false);
    expect(await storedHours(account)).toEqual({
      [result.timeEntryId as string]: 999.49,
    });
  });

  it("leaves a billed entry alone and takes the break from the others", async () => {
    const long = await seedSession(account, 7, 1.3, "5.70");
    const billed = await seedSession(account, 1, 0.8, "0.20", {
      isBilled: true,
    });
    await checkInAt(account, hoursAgo(0.2));

    await webCaller(account).enterprise.checkOut();

    expect(await storedHours(account)).toEqual({
      [long.entry.id]: 5.4,
      [billed.entry.id]: 0.2,
    });
    expect(await loadCheckIn(billed.checkIn.id)).toEqual(billed.checkIn);
  });

  it("leaves an entry alone that is billed during the check-out", async () => {
    const long = await seedSession(account, 7, 1.3, "5.70");
    const short = await seedSession(account, 1, 0.8, "0.20");
    await checkInAt(account, hoursAgo(0.2));

    const { checkOut } = await db.transaction(async (tx) => {
      await tx
        .update(timeEntries)
        .set({ isBilled: true })
        .where(eq(timeEntries.id, short.entry.id));
      const checkOut = webCaller(account).enterprise.checkOut();
      await untilWaiting(tx);
      return { checkOut };
    });
    await checkOut;

    expect(await storedHours(account)).toEqual({
      [long.entry.id]: 5.4,
      [short.entry.id]: 0.2,
    });
  });

  it("gives a prepaid card its hours back with the removed entry", async () => {
    const client = await seedClient(account);
    const card = await seedPackage(account, client.id, {
      usedHours: "0.20",
      remainingHours: "9.80",
    });
    await seedSession(account, 7, 1.3, "5.70");
    const short = await seedSession(account, 1, 0.8, "0.20", {
      clientId: client.id,
      isPrepaid: true,
      prepaidPackageId: card.id,
    });
    await db.insert(prepaidUsage).values({
      prepaidPackageId: card.id,
      timeEntryId: short.entry.id,
      hoursUsed: "0.20",
      valueUsed: "160.00",
    });
    await checkInAt(account, hoursAgo(0.2));

    await webCaller(account).enterprise.checkOut();

    expect(await storedHours(account)).not.toHaveProperty(short.entry.id);
    expect(
      await db.query.prepaidPackages.findFirst({
        where: eq(prepaidPackages.id, card.id),
      }),
    ).toMatchObject({ usedHours: "0.00", remainingHours: "10.00" });
  });

  const used = { usedHours: "0.20", remainingHours: "9.80" };
  const unused = { usedHours: "0.00", remainingHours: "10.00" };

  /** The same day, with the short entry on one of two cards. */
  async function seedCards() {
    const client = await seedClient(account);
    const oldCard = await seedPackage(account, client.id, used);
    const newCard = await seedPackage(account, client.id);
    const long = await seedSession(account, 7, 1.3, "5.70");
    const { entry } = await seedSession(account, 1, 0.8, "0.20", {
      clientId: client.id,
      isPrepaid: true,
      prepaidPackageId: oldCard.id,
    });
    await db.insert(prepaidUsage).values({
      prepaidPackageId: oldCard.id,
      timeEntryId: entry.id,
      hoursUsed: "0.20",
      valueUsed: "160.00",
    });
    const open = await checkInAt(account, hoursAgo(0.2));
    return { oldCard, newCard, long, entry, open };
  }

  async function expectUnused(...cards: { id: string }[]) {
    for (const { id } of cards) {
      expect(
        await db.query.prepaidPackages.findFirst({
          where: eq(prepaidPackages.id, id),
        }),
      ).toMatchObject(unused);
    }
  }

  // Two tabs: one names the check-in, the other takes the open one.
  const orders = [
    { order: "with the named one first", named: [true, false] },
    { order: "with the named one last", named: [false, true] },
  ];
  const checkOuts = (id: string, named: boolean[]) =>
    named.map(
      (name) => () =>
        webCaller(account).enterprise.checkOut(
          name ? { checkInId: id } : undefined,
        ),
    );
  const oneCheckOut = [
    { status: "fulfilled" },
    { status: "rejected", reason: { code: "NOT_FOUND" } },
  ];

  it.each(orders)("one break for two at once, $order", async ({ named }) => {
    const { oldCard, long, entry, open } = await seedCards();
    const [first, second] = checkOuts(open.id, named);

    expect(await inOrder(account, first, second)).toMatchObject(oneCheckOut);

    expect(await storedHours(account)).toEqual({ [long.entry.id]: 5.6 });
    await expectUnused(oldCard);
    const log = await db.query.orgAuditLogs.findMany({
      where: eq(orgAuditLogs.organizationId, account.orgId),
    });
    expect(log.map((row) => row.action).sort()).toEqual([
      "time_entry_deleted",
      "time_entry_updated",
    ]);
    const tombstones = await db.query.desktopSyncTombstones.findMany({
      where: eq(desktopSyncTombstones.userId, account.userId),
    });
    expect(tombstones.map((t) => t.entityId)).toEqual([entry.id]);
  });

  it.each(orders)("one entry for two at once, $order", async ({ named }) => {
    const long = await seedSession(account, 8, 2.3, "5.70");
    const open = await checkInAt(account, hoursAgo(1));
    const [first, second] = checkOuts(open.id, named);

    expect(await inOrder(account, first, second)).toMatchObject(oneCheckOut);

    const { timeEntryId } = (await loadCheckIn(open.id)) ?? {};
    expect(await storedHours(account)).toEqual({
      [long.entry.id]: 5.7,
      [timeEntryId as string]: 0.5,
    });
  });

  it("an edit to another card waits for the check-out that came first", async () => {
    const { oldCard, newCard, long, entry } = await seedCards();
    const { enterprise, prepaid } = webCaller(account);

    expect(
      await inOrder(
        account,
        () => enterprise.checkOut(),
        () =>
          prepaid.bulkAssignEntries({
            packageId: newCard.id,
            timeEntryIds: [entry.id],
          }),
      ),
      // The break used up the entry, so there is nothing left to move.
    ).toMatchObject(oneCheckOut);

    expect(await storedHours(account)).toEqual({ [long.entry.id]: 5.6 });
    await expectUnused(oldCard, newCard);
  });

  it("locks the new card first when an entry changes card meanwhile", async () => {
    const { oldCard, newCard, long, entry } = await seedCards();

    // An edit holds the new card and then wants the entry: card before entry.
    const { checkOut } = await db.transaction(async (edit) => {
      await edit
        .update(prepaidPackages)
        .set(used)
        .where(eq(prepaidPackages.id, newCard.id));
      // The entry moves to that card while the check-out, which has looked up
      // the old one, waits for it.
      const started = await db.transaction(async (move) => {
        await move
          .update(prepaidPackages)
          .set(unused)
          .where(eq(prepaidPackages.id, oldCard.id));
        const checkOut = webCaller(account).enterprise.checkOut();
        await untilWaiting(move);
        await move
          .update(timeEntries)
          .set({ prepaidPackageId: newCard.id })
          .where(eq(timeEntries.id, entry.id));
        await move
          .update(prepaidUsage)
          .set({ prepaidPackageId: newCard.id })
          .where(eq(prepaidUsage.timeEntryId, entry.id));
        return { checkOut };
      });
      // Now the check-out waits for the new card. It must not hold the entry.
      await untilWaiting(edit);
      await edit
        .select({ id: timeEntries.id })
        .from(timeEntries)
        .where(eq(timeEntries.id, entry.id))
        .for("update");
      return started;
    });
    await checkOut;

    expect(await storedHours(account)).toEqual({ [long.entry.id]: 5.6 });
    await expectUnused(oldCard, newCard);
  });

  it("saves nothing when the change cannot be logged", async () => {
    const { oldCard, long, entry, open } = await seedCards();

    // The entry is removed and the card has its hours back before the log.
    await withFailingAudit(account.orgId, async () => {
      await expect(
        webCaller(account).enterprise.checkOut(),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    });

    expect(await loadCheckIn(open.id)).toEqual(open);
    expect(await storedHours(account)).toEqual({
      [long.entry.id]: 5.7,
      [entry.id]: 0.2,
    });
    expect(
      await db.query.prepaidPackages.findFirst({
        where: eq(prepaidPackages.id, oldCard.id),
      }),
    ).toMatchObject(used);
    expect(
      await db.query.desktopSyncTombstones.findMany({
        where: eq(desktopSyncTombstones.userId, account.userId),
      }),
    ).toEqual([]);
  });

  const openCheckIns = () =>
    db.query.checkIns.findMany({
      where: and(
        eq(checkIns.userId, account.userId),
        isNull(checkIns.checkedOutAt),
      ),
    });

  it("one open check-in for two check-ins at once", async () => {
    const { enterprise } = webCaller(account);

    expect(
      await inOrder(
        account,
        () => enterprise.checkIn(),
        () => enterprise.checkIn(),
      ),
    ).toMatchObject([
      { status: "fulfilled" },
      { status: "rejected", reason: { code: "BAD_REQUEST" } },
    ]);

    expect(await openCheckIns()).toHaveLength(1);
  });

  it("a check-in waits for the check-out that came first", async () => {
    const before = await checkInAt(account, hoursAgo(1));
    const { enterprise } = webCaller(account);

    expect(
      await inOrder(
        account,
        () => enterprise.checkOut(),
        () => enterprise.checkIn(),
      ),
    ).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);

    expect(await loadCheckIn(before.id)).toMatchObject({ checkedOutAt: NOW });
    expect(await openCheckIns()).toMatchObject([{ checkedInAt: NOW }]);
  });

  it("a check-out waits for the check-in that came first", async () => {
    const before = await checkInAt(account, hoursAgo(1));
    const { enterprise } = webCaller(account);

    expect(
      await inLine(
        (gate) =>
          gate
            .select({ id: checkIns.id })
            .from(checkIns)
            .where(eq(checkIns.id, before.id))
            .for("update"),
        () => enterprise.checkIn(),
        () => enterprise.checkOut(),
      ),
    ).toMatchObject([
      { status: "rejected", reason: { code: "BAD_REQUEST" } },
      { status: "fulfilled" },
    ]);

    expect(await openCheckIns()).toEqual([]);
  });

  // Each of them saves the flex of the day the check-out saves it for.
  const DAY = "2026-12-01";
  type Enterprise = ReturnType<typeof webCaller>["enterprise"];
  type Ids = { projectId: string; absenceTypeId: string; userId: string };
  const others: {
    name: string;
    seed?: (ids: Ids) => PromiseLike<unknown>;
    run: (enterprise: Enterprise, ids: Ids) => Promise<unknown>;
    flex: { actualHours: string; expectedHours?: string };
  }[] = [
    {
      name: "a timesheet cell",
      run: (enterprise, { projectId }) =>
        enterprise.setTimesheetCell({ projectId, date: DAY, hours: 2 }),
      flex: { actualHours: "3.00" },
    },
    {
      name: "an absence on the timesheet",
      run: (enterprise, { absenceTypeId }) =>
        enterprise.setAbsenceCell({ absenceTypeId, date: DAY, hours: 8 }),
      flex: { actualHours: "1.00", expectedHours: "0.00" },
    },
    {
      name: "a recalculation",
      run: (enterprise, { userId }) =>
        enterprise.recalculateDay({ userId, date: DAY }),
      flex: { actualHours: "1.00" },
    },
    {
      name: "a copied week",
      seed: ({ projectId }) =>
        seedEntry(account, {
          projectId,
          date: new Date("2026-11-24T00:00:00Z"),
          hours: "2.00",
        }),
      run: (enterprise) =>
        enterprise.copyTimesheetWeek({ weekStart: "2026-11-30" }),
      flex: { actualHours: "3.00" },
    },
    {
      name: "a change to the work plan",
      seed: async ({ userId }) => {
        const organizationId = account.orgId;
        const validFrom = "2026-01-01";
        const [plan] = await db
          .insert(workPlans)
          .values({ organizationId, name: "Plan" })
          .returning();
        await db.insert(workPlanVersions).values({
          organizationId,
          planId: plan.id,
          validFrom,
          weeks: [
            [{ weekday: 2, start: "08:00", end: "15:30", breakMinutes: 0 }],
          ],
        });
        await db
          .insert(workPlanAssignments)
          .values({ organizationId, planId: plan.id, userId, validFrom });
      },
      run: (enterprise) =>
        enterprise.workPlanSetDeviation({
          date: DAY,
          kind: "worked",
          startTime: "08:00",
          endTime: "13:00",
        }),
      flex: { actualHours: "5.00", expectedHours: "7.50" },
    },
    {
      name: "a return from sick leave",
      seed: ({ userId, absenceTypeId }) =>
        db.insert(absenceRequests).values({
          userId,
          organizationId: account.orgId,
          absenceTypeId,
          startDate: DAY,
          status: "approved",
        }),
      run: async (enterprise, { userId }) => {
        const [request] = await db
          .select({ id: absenceRequests.id })
          .from(absenceRequests)
          .where(eq(absenceRequests.userId, userId));
        return enterprise.reportWell({
          requestId: request.id,
          lastSickDate: DAY,
        });
      },
      flex: { actualHours: "1.00", expectedHours: "0.00" },
    },
  ];

  describe.each(others)("the flex of a day with $name", (other) => {
    it.each([
      { order: "first, new day", checkOutFirst: true, saved: false },
      { order: "first, saved day", checkOutFirst: true, saved: true },
      { order: "last, new day", checkOutFirst: false, saved: false },
      { order: "last, saved day", checkOutFirst: false, saved: true },
    ])("counts both, check-out $order", async ({ checkOutFirst, saved }) => {
      const { userId, orgId } = account;
      const client = await seedClient(account);
      const project = await seedProject(account, client.id);
      const [absenceType] = await db
        .insert(absenceTypes)
        .values({
          organizationId: orgId,
          name: "Omsorgsdag",
          requiresApproval: false,
        })
        .returning();
      const ids = {
        projectId: project.id,
        absenceTypeId: absenceType.id,
        userId,
      };
      await other.seed?.(ids);
      if (saved) {
        await db.insert(flexEntries).values({
          userId,
          organizationId: orgId,
          date: DAY,
          expectedHours: "7.40",
          delta: "-7.40",
        });
      }
      await checkInAt(account, hoursAgo(1));
      const { enterprise } = webCaller(account);
      const checkOut = () => enterprise.checkOut();
      const change = () => other.run(enterprise, ids);

      // Reading flex is free, saving it waits: the first has done its sum.
      let saving: number | undefined;
      const results = await inLine(
        (gate) => gate.execute(sql`LOCK TABLE flex_entries IN SHARE MODE`),
        checkOutFirst ? checkOut : change,
        checkOutFirst ? change : checkOut,
        {
          bothWait: async (gate) => {
            const [row] = await gate.execute<{ saving: number }>(
              sql`SELECT count(*)::int AS saving FROM pg_locks
                  WHERE NOT granted AND relation = 'flex_entries'::regclass
                    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
            );
            saving = row.saving;
          },
        },
      );

      expect(results).toMatchObject([
        { status: "fulfilled" },
        { status: "fulfilled" },
      ]);
      expect(
        await db.query.flexEntries.findMany({
          where: eq(flexEntries.userId, userId),
        }),
      ).toMatchObject([other.flex]);
      // The other one waits before it does its sum.
      expect(saving).toBe(1);
    });
  });
});
