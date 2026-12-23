/**
 * Every token procedure in the extension router answers an unknown, revoked or
 * expired token the same way, and the two timer reads keep their exact shape:
 * published extension and desktop versions depend on both.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, extensionTokens, projects } from "@/lib/db/schema";
import {
  type Account,
  deviceCaller,
  seedAccount,
} from "../ext/__tests__/fixture";
import { extensionRouter } from "../extension";

const enabled = process.env.TT_DB_TESTS === "1";
const ID = "00000000-0000-4000-8000-000000000000";

const INPUTS: Record<string, Record<string, unknown>> = {
  listOrganizations: {},
  getTimerState: {},
  updateTimerState: { isRunning: false },
  getTimerStateWithVersion: {},
  setPrepaidChoice: { clientId: ID, choice: { mode: "auto" } },
  claimForStop: { expectedVersion: 1, source: "extension" },
  confirmStop: { version: 1, source: "extension" },
  cancelStop: { version: 1, source: "extension" },
  getProjectsAndClients: {},
  createTask: { title: "Opgave" },
  matchUrlToProject: { url: "https://example.com" },
  getUrlPatterns: {},
  reportIdleState: { isIdle: true },
  getIdleSettings: {},
  updateIdleThreshold: { thresholdMinutes: 5 },
  quickStart: {},
  quickStop: {},
  getRecentEntries: {},
  getTimeEntries: { startDate: "2026-12-01" },
  getPrepaidPackages: {},
  createTimeEntry: { description: "Arbejde", hours: 1, date: "2026-12-01" },
  updateTimeEntry: {
    id: ID,
    description: "Arbejde",
    hours: 1,
    date: "2026-12-01",
  },
  deleteTimeEntry: { id: ID },
};

/** Procedures without a token check that throws. */
const NOT_COVERED = [
  "generateToken",
  "listTokens",
  "revokeToken",
  "validateToken",
];

type Caller = Record<string, (input: unknown) => Promise<unknown>>;
const caller = () => deviceCaller().extension as unknown as Caller;

describe.skipIf(!enabled)("extension token check", () => {
  const tokens: Record<string, string> = { unknown: "no-such-token" };

  beforeAll(async () => {
    const revoked = await seedAccount();
    const expired = await seedAccount();
    await db
      .update(extensionTokens)
      .set({ isRevoked: true })
      .where(eq(extensionTokens.id, revoked.tokenId));
    await db
      .update(extensionTokens)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(extensionTokens.id, expired.tokenId));
    tokens.revoked = revoked.token;
    tokens.expired = expired.token;
  });

  it("covers every token procedure in the router", () => {
    const own = Object.keys(extensionRouter._def.procedures);
    expect([...Object.keys(INPUTS), ...NOT_COVERED].sort()).toEqual(own.sort());
  });

  describe.each(["unknown", "revoked", "expired"])("%s token", (kind) => {
    it.each(Object.keys(INPUTS))("%s is refused", async (name) => {
      await expect(
        caller()[name]({ token: tokens[kind], ...INPUTS[name] }),
      ).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: "Ugyldig token",
      });
    });

    it("validateToken answers without throwing", async () => {
      expect(await caller().validateToken({ token: tokens[kind] })).toEqual({
        valid: false,
        user: null,
      });
    });
  });
});

describe.skipIf(!enabled)("extension timer reads", () => {
  let account: Account;
  let ids: { projectId: string; clientId: string };

  beforeAll(async () => {
    account = await seedAccount();
    const own = { userId: account.userId, organizationId: account.orgId };
    const [client] = await db
      .insert(clients)
      .values({ ...own, name: "Kunde" } as never)
      .returning();
    const [project] = await db
      .insert(projects)
      .values({ ...own, name: "Projekt", clientId: client.id } as never)
      .returning();
    ids = { projectId: project.id, clientId: client.id };
  });

  const read = (name: string) => caller()[name]({ token: account.token });

  it("without a timer row", async () => {
    const empty = {
      isRunning: false,
      startTime: null,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: null,
      clientId: null,
      description: "",
      project: null,
      client: null,
      prepaidChoice: null,
      sessionId: null,
    };
    expect(await read("getTimerState")).toStrictEqual({
      ...empty,
      lastSyncedAt: null,
      serverTime: expect.any(String),
      clientUpdate: { status: "ok" },
    });
    expect(await read("getTimerStateWithVersion")).toStrictEqual({
      ...empty,
      taskId: null,
      version: 0,
      intent: null,
      intentAt: null,
      intentFrom: null,
      serverTime: expect.any(String),
      clientUpdate: { status: "ok" },
    });
  });

  it("with a running timer", async () => {
    await caller().quickStart({
      token: account.token,
      description: "Arbejde",
    });
    await caller().updateTimerState({
      token: account.token,
      isRunning: true,
      ...ids,
    });
    const running = {
      isRunning: true,
      startTime: expect.any(String),
      elapsedSeconds: expect.any(Number),
      baseSeconds: 0,
      ...ids,
      description: "Arbejde",
      project: { id: ids.projectId, name: "Projekt", clientId: ids.clientId },
      client: { id: ids.clientId, name: "Kunde" },
      prepaidChoice: null,
      sessionId: expect.any(String),
      sessionStartedAt: expect.any(String),
    };
    expect(await read("getTimerState")).toStrictEqual({
      ...running,
      lastSyncedAt: expect.any(String),
      serverTime: expect.any(String),
      clientUpdate: { status: "ok" },
    });
    expect(await read("getTimerStateWithVersion")).toStrictEqual({
      ...running,
      taskId: null,
      version: expect.any(Number),
      intent: null,
      intentAt: null,
      intentFrom: null,
      serverTime: expect.any(String),
      clientUpdate: { status: "ok" },
    });
  });
});
