/**
 * Starting, reading, stopping and saving a timer through MCP and REST.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { GET as cleanup } from "@/app/api/cron/timer-cleanup/route";
import { POST as stopPost } from "@/app/api/v1/timer/stop/route";
import { db } from "@/lib/db";
import { projects, timeEntries, timerStates } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import {
  apiRequest,
  createApiKey,
  createClientRow,
  mcpTool,
} from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup() {
  const account = await seedAccount();
  const clientId = await createClientRow(account);
  const [project] = await db
    .insert(projects)
    .values({
      name: "Site",
      clientId,
      userId: account.userId,
      organizationId: account.orgId,
    } as never)
    .returning({ id: projects.id });
  const key = await createApiKey(account);
  return { account, clientId, projectId: project.id, key };
}

const entriesOf = (account: Account) =>
  db.query.timeEntries.findMany({
    where: eq(timeEntries.userId, account.userId),
  });

const rowOf = (account: Account) =>
  db.query.timerStates.findFirst({
    where: eq(timerStates.userId, account.userId),
  });

/** Move the running segment back in time */
const age = (account: Account, minutes: number) =>
  db
    .update(timerStates)
    .set({ startTime: new Date(Date.now() - minutes * 60_000) })
    .where(eq(timerStates.userId, account.userId));

describe.skipIf(!enabled)("timer tools", () => {
  it("starts, reports and stops into one entry", async () => {
    const { account, clientId, projectId, key } = await setup();

    const idle = await mcpTool(key, "timer_status");
    expect(idle.data).toMatchObject({ running: false, paused: false });

    const started = await mcpTool(key, "start_timer", {
      projectId,
      description: "Design",
    });
    expect(started.isError).toBe(false);
    await age(account, 90);
    const status = await mcpTool(key, "timer_status");
    expect(status.data).toMatchObject({
      running: true,
      clientId,
      projectId,
      description: "Design",
      elapsedHours: 1.5,
    });

    const stopped = await mcpTool(key, "stop_timer");
    expect(stopped.isError).toBe(false);
    const entries = await entriesOf(account);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      clientId,
      projectId,
      hours: "1.50",
      description: "Design",
    });
    expect((await mcpTool(key, "timer_status")).data.running).toBe(false);
    expect((await mcpTool(key, "stop_timer")).isError).toBe(true);
  });

  it("counts time from before a pause", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId, description: "Call" });
    await db
      .update(timerStates)
      .set({
        baseSeconds: 3600,
        startTime: new Date(Date.now() - 30 * 60_000),
      })
      .where(eq(timerStates.userId, account.userId));

    await mcpTool(key, "stop_timer");
    expect((await entriesOf(account))[0].hours).toBe("1.50");
  });

  it("ends a paused timer's entry at the pause, not at the stop", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);
    expect((await mcpTool(key, "pause_timer")).isError).toBe(false);
    const pausedBy = Date.now();

    vi.useFakeTimers({ toFake: ["Date"], now: pausedBy + 3 * 3_600_000 });
    try {
      expect((await mcpTool(key, "stop_timer")).isError).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const [entry] = await entriesOf(account);
    expect(entry.hours).toBe("1.00");
    expect(entry.endTime?.getTime()).toBeLessThanOrEqual(pausedBy);
    expect(entry.endTime?.getTime()).toBeGreaterThan(pausedBy - 60_000);
  });

  it("stops a timer the cleanup paused after a stop that was never saved", async () => {
    process.env.CRON_SECRET ||= "timer-tools-cron-secret";
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 90);
    await db
      .update(timerStates)
      .set({
        intent: "stopping",
        intentAt: new Date(Date.now() - 6 * 60_000),
        intentFrom: "web",
        stopId: randomUUID(),
      })
      .where(eq(timerStates.userId, account.userId));
    const cleaned = await cleanup(
      new Request("http://test.test/api/cron/timer-cleanup", {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      }) as never,
    );
    expect(cleaned.status).toBe(200);
    expect(await rowOf(account)).toMatchObject({
      isRunning: false,
      intent: null,
    });

    expect((await mcpTool(key, "stop_timer")).isError).toBe(false);
    const entries = await entriesOf(account);
    expect(entries).toHaveLength(1);
    expect(entries[0].hours).toBe("1.40");
    expect(await rowOf(account)).toMatchObject({
      isRunning: false,
      baseSeconds: 0,
      elapsedSeconds: 0,
      intent: null,
    });
  });

  it("refuses to start over a running timer and changes nothing", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId, description: "First" });
    const before = await rowOf(account);

    const second = await mcpTool(key, "start_timer", {
      clientId,
      description: "Second",
    });
    expect(second.isError).toBe(true);
    expect(second.text).toContain("First");
    expect(await rowOf(account)).toMatchObject({
      description: "First",
      version: before?.version,
    });
  });

  it("saves once when two stops arrive together", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);

    const results = await Promise.all([
      mcpTool(key, "stop_timer"),
      mcpTool(key, "stop_timer"),
    ]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await entriesOf(account)).toHaveLength(1);
  });

  it("keeps the timer when saving fails", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);

    // Longer than a description may be, so time.create rejects it
    const failed = await mcpTool(key, "stop_timer", {
      description: "x".repeat(501),
    });
    expect(failed.isError).toBe(true);
    expect(await entriesOf(account)).toHaveLength(0);
    expect(await rowOf(account)).toMatchObject({
      isRunning: true,
      intent: null,
    });

    expect((await mcpTool(key, "stop_timer")).isError).toBe(false);
    expect((await entriesOf(account))[0].hours).toBe("1.00");
  });

  it("needs time:write to start and stop", async () => {
    const { account, clientId } = await setup();
    const reader = await createApiKey(account, ["time:read"]);
    expect((await mcpTool(reader, "timer_status")).isError).toBe(false);
    expect((await mcpTool(reader, "start_timer", { clientId })).isError).toBe(
      true,
    );
    expect((await mcpTool(reader, "stop_timer")).isError).toBe(true);
  });

  it.each([123, "x".repeat(501)])(
    "REST stop refuses a bad description and keeps the timer",
    async (description) => {
      const { account, clientId, key } = await setup();
      await mcpTool(key, "start_timer", { clientId, description: "Fix" });
      await age(account, 30);

      const res = await stopPost(
        apiRequest(key, "/api/v1/timer/stop", { body: { description } }),
      );

      expect(res.status).toBe(400);
      expect(await entriesOf(account)).toHaveLength(0);
    },
  );

  it("stops and saves over REST", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId, description: "Fix" });
    await age(account, 30);

    const res = await stopPost(
      apiRequest(key, "/api/v1/timer/stop", { method: "POST" }),
    );
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ hours: "0.50" });
    expect(await entriesOf(account)).toHaveLength(1);

    const again = await stopPost(
      apiRequest(key, "/api/v1/timer/stop", { method: "POST" }),
    );
    expect(again.status).toBe(404);
  });
});
