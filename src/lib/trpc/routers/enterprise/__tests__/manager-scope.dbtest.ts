/** Lederens rækkevidde i overarbejde og flex: egne medarbejdere, aldrig sig selv. */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  departmentManagers,
  departments,
  employeeProfiles,
  organizationModules,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function profile(
  account: Account,
  role: string,
  departmentId: string | null = null,
) {
  await db.insert(employeeProfiles).values({
    organizationId: account.orgId,
    userId: account.userId,
    role,
    departmentId,
    employmentType: "full_time",
    weeklyHours: "37.0",
    workingDays: ["1", "2", "3", "4", "5"],
  } as never);
}

async function setup() {
  const owner = await seedAccount();
  await db.insert(organizationModules).values({
    id: randomUUID(),
    organizationId: owner.orgId,
    moduleKey: "enterprise",
    isAvailable: true,
    isEnabled: true,
  } as never);
  const manager = await seedMember(owner);
  const [own, other] = await db
    .insert(departments)
    .values([
      { organizationId: owner.orgId, name: "Egen" },
      { organizationId: owner.orgId, name: "Anden" },
    ] as never)
    .returning();
  await db.insert(departmentManagers).values({
    organizationId: owner.orgId,
    departmentId: own.id,
    userId: manager.userId,
    role: "lead",
  } as never);
  const report = await seedMember(owner);
  const outsider = await seedMember(owner);
  await profile(owner, "owner");
  await profile(manager, "manager");
  await profile(report, "member", own.id);
  await profile(outsider, "member", other.id);
  return { owner, manager, report, outsider };
}

const post = (caller: Account, target: Account) =>
  webCaller(caller).enterprise.addOvertimeEntry({
    userId: target.userId,
    type: "adjustment",
    hours: 5,
    note: "Korrektion",
  });

const recalc = (caller: Account, target: Account) =>
  webCaller(caller).enterprise.recalculateDay({
    userId: target.userId,
    date: "2026-03-10",
  });

describe.runIf(enabled)("lederens rækkevidde", () => {
  it("posterer overarbejde for egne medarbejdere, ikke for sig selv", async () => {
    const { owner, manager, report } = await setup();

    await expect(post(manager, manager)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(post(manager, report)).resolves.toMatchObject({
      userId: report.userId,
    });
    // Ejeren har ingen over sig og må stadig rette sin egen saldo.
    await expect(post(owner, owner)).resolves.toMatchObject({
      userId: owner.userId,
    });
  });

  it("genberegner kun flex for egne medarbejdere", async () => {
    const { owner, manager, report, outsider } = await setup();

    await expect(recalc(manager, outsider)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await recalc(manager, report);
    await recalc(owner, outsider);
    await recalc(outsider, outsider);
  });
});
