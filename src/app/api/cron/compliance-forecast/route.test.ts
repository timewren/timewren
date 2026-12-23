import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  /** The audit table: at most one row, for the one employee in the test. */
  audit: [] as { id: string; metadata: unknown; createdAt: Date }[],
  inputs: vi.fn(),
  profiles: vi.fn(),
  lock: vi.fn(),
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_: string, handler: unknown) => handler,
}));
vi.mock("@/lib/db", () => {
  const writes = {
    insert: () => ({
      values: (row: { metadata: unknown; createdAt: Date }) => ({
        returning: async () => {
          mocks.audit.push({ id: "claim-test", ...row });
          return [{ id: "claim-test" }];
        },
      }),
    }),
    update: () => ({
      set: (value: object) => ({
        where: async () => {
          Object.assign(mocks.audit[0], value);
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        mocks.audit.length = 0;
      },
    }),
  };
  const db = {
    ...writes,
    query: {
      organizationModules: {
        findMany: async () => [{ organizationId: "org-test" }],
      },
      employeeProfiles: { findMany: mocks.profiles },
    },
    transaction: async (run: (tx: unknown) => unknown) =>
      run({
        ...writes,
        execute: mocks.lock,
        query: { orgAuditLogs: { findFirst: async () => mocks.audit[0] } },
      }),
  };
  return { db };
});
vi.mock("@/lib/enterprise/compliance-guard", async (original) => ({
  ...(await original<object>()),
  loadComplianceRuleSettings: async () => ({
    referencePeriodMonths: 4,
    rules: { rule48h: "warn", dailyRest: "warn" },
  }),
}));
vi.mock("@/lib/enterprise/compliance-inputs", () => ({
  loadComplianceInputs: mocks.inputs,
}));
vi.mock("@/lib/enterprise/work-plan-load", () => ({
  loadPlanMembers: async () => [
    { userId: "employee-test", departmentId: null },
  ],
  loadPlanLookups: async () =>
    new Map([["employee-test", { hasPlan: () => true }]]),
}));
vi.mock("@/lib/notifications/bus", () => ({
  notify: mocks.notify,
  resolveManagerRecipientIds: async () => ["manager-test", "employee-test"],
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));

import { GET } from "./route";

describe("forecast cron", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-06T06:00:00Z"));
    mocks.profiles.mockResolvedValue([
      { userId: "employee-test", isSelfScheduler: false },
    ]);
    mocks.audit.length = 0;
    mocks.notify.mockResolvedValue({ failed: 0 });
    mocks.inputs.mockResolvedValue({
      entriesByUser: new Map([
        [
          "employee-test",
          [
            {
              date: "2026-11-08",
              hours: 8,
              startTime: new Date("2026-11-08T14:00Z"),
              endTime: new Date("2026-11-08T23:00Z"),
            },
            {
              date: "2026-11-09",
              hours: 8,
              startTime: new Date("2026-11-09T08:00Z"),
              endTime: new Date("2026-11-09T16:00Z"),
            },
          ],
        ],
      ]),
      neutralAbsenceByUser: new Map(),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("sends through the bus to employee and managers and records success", async () => {
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "compliance.forecast",
        userIds: ["employee-test", "manager-test"],
      }),
    );
    expect(mocks.audit).toEqual([
      expect.objectContaining({
        organizationId: "org-test",
        action: "compliance_forecast_sent",
        targetUserId: "employee-test",
        metadata: { weekStart: "2026-11-09" },
      }),
    ]);
  });
  it("does not resend a completed weekly forecast", async () => {
    mocks.audit.push({
      id: "sent-test",
      metadata: { weekStart: "2026-11-09" },
      createdAt: new Date("2026-11-06T05:00:00Z"),
    });
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it("keeps delivery failures retryable", async () => {
    mocks.notify.mockResolvedValueOnce({ failed: 1 });
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.audit).toEqual([]);
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    expect(mocks.audit).toHaveLength(1);
  });
  it("keeps a send that throws retryable", async () => {
    mocks.notify.mockRejectedValueOnce(new Error("bus down"));
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.audit).toEqual([]);
  });
  it.each([
    ["leaves a send that another run has started", "05:55", 0],
    ["takes over a send whose run died", "05:30", 1],
  ])("%s", async (_, startedAt, sends) => {
    mocks.audit.push({
      id: "claim-test",
      metadata: { weekStart: "2026-11-09", status: "sending" },
      createdAt: new Date(`2026-11-06T${startedAt}:00Z`),
    });
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.notify).toHaveBeenCalledTimes(sends);
  });
  it("records intentional channel opt-outs without retrying", async () => {
    mocks.notify.mockResolvedValue({
      deliveries: [],
      sent: 0,
      failed: 0,
      skipped: 0,
    });
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.audit).toHaveLength(1);
  });
  it("skips exempt employees", async () => {
    mocks.profiles.mockResolvedValue([
      { userId: "employee-test", isSelfScheduler: true },
    ]);
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it("does not send on other weekdays", async () => {
    vi.setSystemTime(new Date("2026-11-05T06:00:00Z"));
    await GET(new Request("http://localhost/api/cron/compliance-forecast"));
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});
