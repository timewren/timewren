/**
 * Overlapping runs against a real Postgres: the week's warning goes out once,
 * and no transaction is open while it is being sent.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ notify: vi.fn(), userId: "" }));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_: string, handler: unknown) => handler,
}));
vi.mock("@/lib/notifications/bus", () => ({
  notify: mocks.notify,
  resolveManagerRecipientIds: async () => [],
}));
vi.mock("@/lib/enterprise/work-plan-load", () => ({
  loadPlanMembers: async () => [],
  loadPlanLookups: async (_db: unknown, _org: string) =>
    new Map([[mocks.userId, { hasPlan: () => true }]]),
}));
vi.mock("@/lib/enterprise/compliance-inputs", () => ({
  loadComplianceInputs: async () => ({
    entriesByUser: new Map(),
    neutralAbsenceByUser: new Map(),
  }),
}));
vi.mock("@/lib/enterprise/compliance-forecast", async (original) => ({
  ...(await original<object>()),
  forecastCompliance: () => ({ findings: [{ kind: "test" }] }),
}));

import { db } from "@/lib/db";
import {
  employeeProfiles,
  orgAuditLogs,
  organizationModules,
} from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { GET } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";
const run = () =>
  GET(new Request("http://localhost/api/cron/compliance-forecast"));

describe.skipIf(!enabled)("overlapping compliance forecast runs", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends once, with no transaction open meanwhile", async () => {
    const account = await seedAccount();
    mocks.userId = account.userId;
    await db.insert(organizationModules).values({
      organizationId: account.orgId,
      moduleKey: "enterprise",
      isAvailable: true,
      isEnabled: true,
    } as never);
    await db.insert(employeeProfiles).values({
      userId: account.userId,
      organizationId: account.orgId,
      role: "employee",
      employmentType: "full_time",
      isActive: true,
    } as never);
    // Only the date: the database driver needs its real timers.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-11-06T06:00:00Z"),
    });

    const openTransactions: number[] = [];
    mocks.notify.mockImplementation(async (input: { orgId: string }) => {
      if (input.orgId !== account.orgId) return { failed: 0 };
      await new Promise((resolve) => setTimeout(resolve, 300));
      const [row] = await db.execute<{ open: number }>(sql`
        select count(*)::int as open from pg_stat_activity
        where datname = current_database() and state = 'idle in transaction'`);
      openTransactions.push(row.open);
      return { failed: 0 };
    });

    await Promise.all([run(), run(), run()]);
    await run();

    expect(openTransactions).toEqual([0]);
    const rows = await db
      .select({ metadata: orgAuditLogs.metadata })
      .from(orgAuditLogs)
      .where(
        and(
          eq(orgAuditLogs.organizationId, account.orgId),
          eq(orgAuditLogs.action, "compliance_forecast_sent"),
        ),
      );
    expect(rows).toEqual([{ metadata: { weekStart: "2026-11-09" } }]);
  });
});
