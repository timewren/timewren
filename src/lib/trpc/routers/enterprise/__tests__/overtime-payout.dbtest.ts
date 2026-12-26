/**
 * Paid out overtime, from the overtime page to the payroll run and the report
 * (#1660). The three used different names for the type, and each had its own
 * test data, so nothing failed.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { employeeProfiles, organizationModules } from "@/lib/db/schema";
import { defaultConfigFor } from "@/lib/enterprise/reporting/config";
import { addDaysToDateStr, copenhagenToday } from "@/lib/time/copenhagen";
import {
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.runIf(enabled)("paid out overtime", () => {
  it("reaches the payroll run, the payroll file and the report", async () => {
    const owner = await seedAccount();
    const employee = await seedMember(owner);
    await db.insert(organizationModules).values({
      id: randomUUID(),
      organizationId: owner.orgId,
      moduleKey: "enterprise",
      isAvailable: true,
      isEnabled: true,
    } as never);
    await db.insert(employeeProfiles).values(
      [
        { account: owner, role: "owner", employeeNumber: "1" },
        { account: employee, role: "member", employeeNumber: "2" },
      ].map(({ account, role, employeeNumber }) => ({
        organizationId: owner.orgId,
        userId: account.userId,
        role,
        employeeNumber,
        employmentType: "full_time",
        weeklyHours: "37.0",
        workingDays: ["1", "2", "3", "4", "5"],
      })) as never,
    );
    const { enterprise } = webCaller(owner);
    const wageType = await enterprise.createWageType({
      code: "4711",
      name: "Overtid udbetalt",
    });
    await enterprise.createMappingRule({
      wageTypeId: wageType.id,
      source: "overtime_paid_out",
    });

    await enterprise.addOvertimeEntry({
      userId: employee.userId,
      type: "payout",
      hours: 5,
      note: "Udbetales med lønnen",
    });

    // The tests run in UTC, where the Danish day can be a day ahead.
    const today = copenhagenToday();
    const period = { from: addDaysToDateStr(today, -1), to: today };
    const run = await enterprise.previewPayrollExport(period);
    expect(run.totals).toMatchObject([
      { userId: employee.userId, code: "4711", quantity: 5 },
    ]);
    const file = await enterprise.exportPayrollLines({
      ...period,
      format: "csv",
    });
    expect(file.lines).toBe(1);
    expect(file.data).toContain("4711");

    const report = await enterprise.runReport({
      config: {
        ...defaultConfigFor("flex_overtime"),
        period: { kind: "custom", ...period },
      },
    });
    const paidOut = report.table.columns.findIndex(
      (column) => column.key === "overtimePaidOut",
    );
    expect(paidOut).toBeGreaterThan(-1);
    expect(report.table.totals[paidOut]).toBe(5);
  });
});
