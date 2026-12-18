import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { sendFridayReminders } from "@/lib/cron/friday-reminder";
import { db } from "@/lib/db";
import {
  clients,
  employeeProfiles,
  employmentPeriods,
  mobilePushTokens,
  organizationModules,
  subscriptions,
  timeEntries,
  userNotificationPreferences,
  users,
} from "@/lib/db/schema";
import { enterpriseTimelogImportRouter } from "@/lib/trpc/routers/enterprise/timelog-import";
import {
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { userRouter } from "@/lib/trpc/routers/user";

const push = vi.hoisted(() =>
  vi.fn(async (_userId: string) => ({ sent: 1, subscriptions: 1 })),
);
vi.mock("@/lib/notifications/push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/push")>()),
  pushToUser: push,
}));

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "previews without writes, serializes imports and sends at most one Friday push",
  async () => {
    const owner = await seedAccount();
    const { userId, orgId } = owner;
    const other = await seedAccount();
    await db.insert(employeeProfiles).values([
      { userId, organizationId: orgId },
      { userId: other.userId, organizationId: other.orgId },
    ]);
    await db.insert(organizationModules).values(
      ["enterprise", "clients", "projects", "tasks"].map((moduleKey) => ({
        organizationId: orgId,
        moduleKey,
        isAvailable: true,
        isEnabled: true,
      })),
    );
    const asUser = (userId: string) =>
      enterpriseTimelogImportRouter.createCaller({
        session: {
          user: { id: userId },
          session: { id: `sess-${userId}`, userId },
          activeOrganizationId: orgId,
        },
        db,
        headers: new Headers(),
      } as never);
    const caller = asUser(userId);
    const row = {
      email: `${userId}@device.test`,
      clientName: "North",
      projectName: "Web",
      taskName: "Review",
      activityName: "Design",
      description: "Plan",
      date: "2026-12-14",
      hours: 2,
    };
    const rows = [
      row,
      row,
      { ...row, clientName: "South" },
      { ...row, email: `${other.userId}@device.test` },
    ];
    const restricted = await seedMember(owner, {
      role: "admin",
      readOnlyModules: ["tasks"],
    });
    await expect(
      asUser(restricted.userId).importTimeEntries({ rows, dryRun: false }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await caller.importTimeEntries({ rows })).toMatchObject({
      toImport: 2,
      projectsToCreate: ["North / Web", "South / Web"],
      skippedUnknown: 1,
      skippedDuplicates: 1,
    });
    expect(
      await db.select().from(clients).where(eq(clients.organizationId, orgId)),
    ).toHaveLength(0);
    const explicit = ["Importeret fra TimeLog", "TimeLog"].map(
      (description) => ({ ...row, description }),
    );
    expect((await caller.importTimeEntries({ rows: explicit })).toImport).toBe(
      2,
    );
    expect(
      (
        await caller.importTimeEntries({
          rows: [explicit[0], { ...row, description: null }],
        })
      ).toImport,
    ).toBe(2);
    const run = () => caller.importTimeEntries({ rows, dryRun: false });
    expect(
      (await Promise.all([run(), run()])).map((r) => r.toImport).sort(),
    ).toEqual([0, 2]);
    const entries = await db
      .select()
      .from(timeEntries)
      .where(eq(timeEntries.organizationId, orgId));
    expect(entries).toHaveLength(2);
    for (const field of ["clientId", "projectId", "taskId"] as const)
      expect(new Set(entries.map((e) => e[field]))).toHaveLength(2);
    expect(
      (
        await db.query.users.findFirst({
          where: eq(users.id, userId),
          columns: { fridayReminder: true },
        })
      )?.fridayReminder,
    ).toBe(true);
    await db
      .insert(mobilePushTokens)
      .values({ userId, token: userId, platform: "ios" });
    const friday = () =>
      sendFridayReminders(new Date("2026-12-18T13:00Z"), () => false);
    await db
      .update(users)
      .set({ workSchedule: { "1": 4 } })
      .where(eq(users.id, userId));
    await friday();
    expect(push).not.toHaveBeenCalled();
    await db
      .update(users)
      .set({ workSchedule: { "1": 5 }, fridayReminder: false })
      .where(eq(users.id, userId));
    await friday();
    expect(push).not.toHaveBeenCalled();
    await db
      .update(users)
      .set({ fridayReminder: null })
      .where(eq(users.id, userId));
    await friday();
    expect(push).not.toHaveBeenCalled();
    await db.insert(userNotificationPreferences).values({
      userId,
      organizationId: orgId,
      preferences: { reminder: { push: true } },
    });
    await Promise.all([friday(), friday()]);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ tag: "friday-2026-12-14" }),
    );
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "uses this week's employment and skips gaps",
  async () => {
    const { userId, orgId: organizationId } = await seedAccount();
    const [profile] = await db
      .insert(employeeProfiles)
      .values({ userId, organizationId, weeklyHours: "37" })
      .returning();
    const base = { userId, organizationId, employeeProfileId: profile.id };
    await db.insert(employmentPeriods).values([
      {
        ...base,
        validFrom: "2026-12-14",
        validTo: "2026-12-20",
        workingDays: ["1", "2", "3"],
        weeklyHours: "20",
      },
      {
        ...base,
        validFrom: "2026-12-21",
        validTo: "2026-12-22",
        workingDays: ["1", "2", "3"],
        weeklyHours: "20",
      },
      {
        ...base,
        validFrom: "2026-12-23",
        workingDays: ["1", "2", "3"],
        weeklyHours: "21",
      },
    ]);
    await db.insert(timeEntries).values({
      userId,
      organizationId,
      date: new Date("2026-12-14T12:00Z"),
      hours: "20",
      description: "Test",
    });
    await db
      .insert(mobilePushTokens)
      .values({ userId, token: userId, platform: "ios" });
    const friday = (day: number) =>
      sendFridayReminders(new Date(`2026-12-${day}T13:00Z`), () => false);
    await friday(11);
    await friday(18);
    expect(push.mock.calls.filter(([id]) => id === userId)).toHaveLength(0);
    await db
      .update(timeEntries)
      .set({ hours: "19.99" })
      .where(eq(timeEntries.userId, userId));
    await friday(18);
    expect(push).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ tag: "friday-2026-12-14" }),
    );
    // Two days at 20/3 plus one at 21/3 round to 20.33, not 20.34.
    await db.insert(timeEntries).values({
      userId,
      organizationId,
      date: new Date("2026-12-21T12:00Z"),
      hours: "20.33",
      description: "Split week",
    });
    await friday(25);
    expect(push.mock.calls.filter(([id]) => id === userId)).toHaveLength(1);
    await db
      .update(timeEntries)
      .set({ hours: "20.32" })
      .where(eq(timeEntries.userId, userId));
    await friday(25);
    expect(push).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ tag: "friday-2026-12-21" }),
    );
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "allows opting out after a paid trial has expired",
  async () => {
    const { userId, orgId } = await seedAccount();
    await db
      .update(subscriptions)
      .set({ status: "trialing", trialEndsAt: new Date(0) })
      .where(eq(subscriptions.userId, userId));
    const caller = userRouter.createCaller({
      session: {
        user: { id: userId },
        session: { id: `sess-${userId}`, userId },
        activeOrganizationId: orgId,
      },
      db,
      headers: new Headers(),
    } as never);
    await caller.setFridayReminder(false);
    expect(await caller.getFridayReminder()).toBe(false);
    await expect(caller.setFridayReminder(true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "preserves explicit descriptions across TimeLog batches in either order",
  async () => {
    const { userId, orgId } = await seedAccount();
    await db.insert(employeeProfiles).values({ userId, organizationId: orgId });
    await db.insert(organizationModules).values({
      organizationId: orgId,
      moduleKey: "enterprise",
      isAvailable: true,
      isEnabled: true,
    });
    const caller = enterpriseTimelogImportRouter.createCaller({
      session: {
        user: { id: userId },
        session: { id: `sess-${userId}`, userId },
        activeOrganizationId: orgId,
      },
      db,
      headers: new Headers(),
    } as never);
    const row = {
      email: `${userId}@device.test`,
      date: "2026-12-14",
      projectName: null,
      hours: 2,
      description: null,
    };
    const explicit = { ...row, description: "Importeret fra TimeLog" };
    const first = [
      explicit,
      ...Array.from({ length: 1999 }, (_, i) => ({
        ...row,
        description: String(i),
      })),
    ];
    const second = [
      row,
      { ...row, hours: 3 },
      { ...row, hours: 4, description: "TimeLog" },
    ];
    const third = [
      { ...explicit, hours: 3 },
      { ...row, hours: 4 },
    ];
    for (const dryRun of [true, false]) {
      for (const rows of [first, second, third]) {
        expect(
          (await caller.importTimeEntries({ rows, dryRun })).toImport,
        ).toBe(rows.length);
      }
    }
    for (const rows of [third, second, first])
      expect(
        (await caller.importTimeEntries({ rows, dryRun: false })).toImport,
      ).toBe(0);
    await db.insert(timeEntries).values({
      userId,
      organizationId: orgId,
      date: new Date("2026-12-14T12:00Z"),
      hours: "5",
      source: "import",
      description: explicit.description,
    });
    expect(
      (await caller.importTimeEntries({ rows: [{ ...row, hours: 5 }] }))
        .toImport,
    ).toBe(0);
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "rounds a split contract target of 23.675 up to 23.68 hours",
  async () => {
    const { userId, orgId: organizationId } = await seedAccount();
    const [profile] = await db
      .insert(employeeProfiles)
      .values({ userId, organizationId })
      .returning();
    const base = {
      userId,
      organizationId,
      employeeProfileId: profile.id,
      workingDays: ["1", "2", "3", "4"],
    };
    await db.insert(employmentPeriods).values([
      {
        ...base,
        validFrom: "2026-12-14",
        validTo: "2026-12-16",
        weeklyHours: "20.9",
      },
      { ...base, validFrom: "2026-12-17", weeklyHours: "32" },
    ]);
    await db.insert(timeEntries).values({
      userId,
      organizationId,
      date: new Date("2026-12-14T12:00Z"),
      hours: "23.68",
      description: "Split week",
    });
    await db
      .insert(mobilePushTokens)
      .values({ userId, token: userId, platform: "ios" });
    const friday = () =>
      sendFridayReminders(new Date("2026-12-18T13:00Z"), () => false);
    await friday();
    expect(push.mock.calls.filter(([id]) => id === userId)).toHaveLength(0);
    await db
      .update(timeEntries)
      .set({ hours: "23.67" })
      .where(eq(timeEntries.userId, userId));
    await friday();
    expect(push.mock.calls.filter(([id]) => id === userId)).toHaveLength(1);
  },
);
