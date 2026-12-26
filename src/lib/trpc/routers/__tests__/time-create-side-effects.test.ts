/**
 * `time.create` sender mailen om lav klippekortsaldo og webhooks gennem
 * `afterCommit` (#1406). Uden en kaldertransaktion skal de sendes straks som
 * før; med en skal de vente, til kalderen kører dem.
 */
import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AfterCommitEffect } from "@/lib/autopilot/auto-apply";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/db/index", () => ({ db: {} }));
vi.mock("@/lib/auth/active-org", () => ({
  resolveActiveOrgId: vi.fn(async () => "org-test"),
}));
vi.mock("../enterprise/middleware", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../enterprise/middleware")>()),
  resolveModules: vi.fn(async () => ({
    raw: new Map(),
    isAvailable: () => true,
    isEnabled: () => true,
  })),
}));
vi.mock("../prepaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../prepaid")>()),
  checkAndSendLowBalanceAlert: vi.fn(async () => {}),
  lockPrepaidPackages: vi.fn(async () => {}),
  deductHoursCore: vi.fn(async () => ({
    overflowedToInvoice: false,
    packageName: "10 timer",
    remainingHours: 1,
    totalHours: 10,
    hoursDeducted: 2,
  })),
}));
vi.mock("@/lib/telemetry/track", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/email/engagement", () => ({
  sendFirstTimeEntryEmail: vi.fn(async () => {}),
}));
vi.mock("@/lib/webhooks/events", () => ({ emitWebhookEvent: vi.fn() }));

import { emitWebhookEvent } from "@/lib/webhooks/events";
import { checkAndSendLowBalanceAlert } from "../prepaid";
import { timeRouter } from "../time";

const USER = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const PACKAGE = "44444444-4444-4444-8444-444444444444";

const SAVED_ENTRY = {
  id: ENTRY,
  userId: USER,
  projectId: PROJECT,
  clientId: null,
  description: "",
  date: new Date("2026-07-16T00:00:00.000Z"),
  hours: "2",
};

function makeDb() {
  const tables: Record<string, Record<string, unknown>> = {
    subscriptions: { id: "sub", userId: USER, status: "active" },
    projects: {
      id: PROJECT,
      name: "Rådgivning",
      hourlyRate: null,
      clientId: null,
    },
    users: { defaultHourlyRate: null },
    prepaidPackages: {
      id: PACKAGE,
      remainingHours: "1",
      totalHours: "10",
      clientId: null,
      projectId: PROJECT,
      lowBalanceAlertSentAt: null,
    },
  };
  const inserts: Record<string, unknown>[] = [];

  const chain: Record<string, unknown> = {};
  for (const method of [
    "set",
    "from",
    "where",
    "for",
    "limit",
    "offset",
    "orderBy",
    "groupBy",
    "innerJoin",
    "leftJoin",
    "onConflictDoNothing",
  ]) {
    chain[method] = () => chain;
  }
  chain.returning = async () => [SAVED_ENTRY];
  // biome-ignore lint/suspicious/noThenProperty: bevidst thenable db-builder
  chain.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve([SAVED_ENTRY]).then(resolve);

  const db = {
    select: () => chain,
    update: () => chain,
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        if (getTableName(table as never) === "time_entries") {
          inserts.push(values);
        }
        return chain;
      },
    }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    query: new Proxy(
      {},
      {
        get: (_target, table) => ({
          findFirst: async () => tables[String(table)] ?? null,
          findMany: async () => [],
        }),
      },
    ),
  };
  return { db, inserts };
}

const caller = (db: unknown, extra: Record<string, unknown> = {}) =>
  timeRouter.createCaller({
    db,
    headers: new Headers(),
    session: { user: { id: USER } },
    ...extra,
  } as never);

const INPUT = {
  projectId: PROJECT,
  description: "Almindelig registrering",
  hours: 2,
  date: "2026-07-16",
  prepaidPackageId: PACKAGE,
};

const webhookTypes = () =>
  vi.mocked(emitWebhookEvent).mock.calls.map(([event]) => event.eventType);

beforeEach(() => vi.clearAllMocks());

describe("time.create: mail om lav saldo og webhooks", () => {
  it("sendes ved en almindelig registrering", async () => {
    const { db } = makeDb();

    await caller(db).create(INPUT);

    expect(checkAndSendLowBalanceAlert).toHaveBeenCalledWith(
      db,
      USER,
      PACKAGE,
      expect.objectContaining({ remainingHours: 1, totalHours: 10 }),
    );
    expect(webhookTypes()).toEqual(["time_entry.created"]);
  });

  it("venter, når kalderen kører dem efter sin egen commit", async () => {
    const { db } = makeDb();
    const effects: AfterCommitEffect[] = [];

    await caller(db, {
      afterCommit: (effect: AfterCommitEffect) => effects.push(effect),
    }).create(INPUT);

    expect(checkAndSendLowBalanceAlert).not.toHaveBeenCalled();
    expect(emitWebhookEvent).not.toHaveBeenCalled();

    for (const effect of effects) await effect(db as never);

    expect(checkAndSendLowBalanceAlert).toHaveBeenCalledOnce();
    expect(webhookTypes()).toEqual(["time_entry.created"]);
  });

  it("ignorerer en klients forsøg på at mærke posten som autoført", async () => {
    const { db, inserts } = makeDb();

    await caller(db).create({ ...INPUT, source: "autopilot" } as never);

    expect(inserts[0].source).toBe("manual");
  });
});
