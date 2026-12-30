/**
 * Attendance and overtime in the report belong to the Danish day, also when
 * the server runs in UTC, as these tests do (#1755).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  checkIns,
  employeeProfiles,
  organizations,
  overtimeLedger,
} from "@/lib/db/schema";
import { getVisibleScope } from "@/lib/enterprise/scope";
import { seedEntry } from "@/lib/trpc/routers/__tests__/db-seed";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { buildEnterpriseDataset } from "../dataset";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("buildEnterpriseDataset", () => {
  let account: Account;
  let profileId: string;

  beforeEach(async () => {
    account = await seedAccount();
    profileId = randomUUID();
    await db.insert(employeeProfiles).values({
      id: profileId,
      userId: account.userId,
      organizationId: account.orgId,
      role: "admin",
    });
    await db
      .update(organizations)
      .set({ breakMinutesPerDay: 30, breakPolicy: "unpaid_excluded" })
      .where(eq(organizations.id, account.orgId));
  });

  const attend = (
    checkedInAt: string,
    hours: number,
    timeEntryId: string | null = null,
  ) =>
    db.insert(checkIns).values({
      userId: account.userId,
      organizationId: account.orgId,
      checkedInAt: new Date(checkedInAt),
      checkedOutAt: new Date(Date.parse(checkedInAt) + hours * 3_600_000),
      timeEntryId,
    });

  const report = async (from: string, to: string) =>
    buildEnterpriseDataset(db, {
      orgId: account.orgId,
      from,
      to,
      today: to,
      scope: await getVisibleScope(db, {
        orgId: account.orgId,
        orgRole: "admin",
        employeeProfileId: profileId,
        session: { user: { id: account.userId } },
      }),
    });

  it.each([
    // 00:30 in Denmark on the first of the month
    { season: "summer", at: "2026-06-30T22:30:00Z", month: "2026-07" },
    { season: "winter", at: "2026-11-30T23:30:00Z", month: "2026-12" },
  ])(
    "counts a night shift on its Danish day in $season",
    async ({ at, month }) => {
      await attend(at, 7);
      const day = { date: `${month}-01`, hours: 7, breakDeductedHours: 0.5 };

      expect((await report(`${month}-01`, `${month}-05`)).checkIns).toEqual([
        { userId: account.userId, ...day },
      ]);
      // The day before, also as the last day of a period
      const before = at.slice(0, 10);
      expect((await report(before, before)).checkIns).toEqual([]);
    },
  );

  it("counts overtime made after midnight in Denmark in the new period", async () => {
    await db.insert(overtimeLedger).values({
      userId: account.userId,
      organizationId: account.orgId,
      type: "adjustment",
      hours: "2.00",
      createdAt: new Date("2026-06-30T22:30:00Z"),
    });

    expect((await report("2026-07-01", "2026-07-05")).overtime).toMatchObject([
      { date: "2026-07-01", hours: 2 },
    ]);
    expect((await report("2026-06-30", "2026-06-30")).overtime).toEqual([]);
  });

  it("keeps time entries on their own date", async () => {
    await seedEntry(account, {
      date: new Date("2026-07-01T00:00:00Z"),
      hours: "3.00",
    });

    expect((await report("2026-07-01", "2026-07-01")).time).toMatchObject([
      { date: "2026-07-01", hours: 3 },
    ]);
    expect((await report("2026-06-30", "2026-06-30")).time).toEqual([]);
    expect((await report("2026-07-02", "2026-07-02")).time).toEqual([]);
  });

  it("counts a check-in of 1000 hours only when it has a time entry", async () => {
    const entry = await seedEntry(account, {
      date: new Date("2026-07-01T00:00:00Z"),
      hours: "999.50",
    });
    await attend("2026-07-01T08:00:00Z", 1000, entry.id);
    await attend("2026-07-02T08:00:00Z", 1000);

    expect((await report("2026-07-01", "2026-07-05")).checkIns).toEqual([
      {
        userId: account.userId,
        date: "2026-07-01",
        hours: 1000,
        breakDeductedHours: 0.5,
      },
    ]);
  });
});
