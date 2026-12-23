/**
 * Pausing, resuming and switching the timer through MCP.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { timeEntries, timerSessions, timerStates } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { createApiKey, createClientRow, mcpTool } from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup() {
  const account = await seedAccount();
  const clientId = await createClientRow(account);
  const otherId = await createClientRow(account, { name: "Bageriet" });
  return { account, clientId, otherId, key: await createApiKey(account) };
}

const entriesOf = (account: Account) =>
  db.query.timeEntries.findMany({
    where: eq(timeEntries.userId, account.userId),
  });

const rowOf = (account: Account) =>
  db.query.timerStates.findFirst({
    where: eq(timerStates.userId, account.userId),
  });

const activeSessions = async (account: Account) =>
  (
    await db.query.timerSessions.findMany({
      where: eq(timerSessions.userId, account.userId),
    })
  ).filter((s) => ["running", "paused", "stopping"].includes(s.status));

const age = (account: Account, minutes: number) =>
  db
    .update(timerStates)
    .set({ startTime: new Date(Date.now() - minutes * 60_000) })
    .where(eq(timerStates.userId, account.userId));

describe.skipIf(!enabled)("pause, resume and switch", () => {
  it("keeps the time, client and session across a pause", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId, description: "Design" });
    const session = (await rowOf(account))?.currentSessionId;
    await age(account, 60);

    const paused = await mcpTool(key, "pause_timer");
    expect(paused.data).toMatchObject({
      running: false,
      paused: true,
      elapsedHours: 1,
      clientId,
      description: "Design",
    });
    expect(await entriesOf(account)).toHaveLength(0);

    const resumed = await mcpTool(key, "resume_timer");
    expect(resumed.data).toMatchObject({ running: true, elapsedHours: 1 });
    expect(await rowOf(account)).toMatchObject({
      currentSessionId: session,
      clientId,
      description: "Design",
    });
    await age(account, 30);

    expect((await mcpTool(key, "stop_timer")).data).toMatchObject({
      hours: "1.50",
      clientId,
    });
    expect(await entriesOf(account)).toHaveLength(1);
  });

  it("does not add time when paused or resumed twice", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);
    await Promise.all([
      mcpTool(key, "pause_timer"),
      mcpTool(key, "pause_timer"),
    ]);
    expect((await rowOf(account))?.baseSeconds).toBeLessThanOrEqual(3602);
    await Promise.all([
      mcpTool(key, "resume_timer"),
      mcpTool(key, "resume_timer"),
    ]);
    expect((await mcpTool(key, "timer_status")).data.elapsedHours).toBe(1);
    expect(await activeSessions(account)).toHaveLength(1);
  });

  it("cannot bring a stopped timer back", async () => {
    const { account, clientId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);
    await Promise.all([
      mcpTool(key, "stop_timer"),
      mcpTool(key, "pause_timer"),
    ]);
    // Whichever came first, the hour is saved once or still on the timer
    const saved = await entriesOf(account);
    const status = (await mcpTool(key, "timer_status")).data;
    if (saved.length === 0) {
      expect(status).toMatchObject({ paused: true, elapsedHours: 1 });
    } else {
      expect(saved).toHaveLength(1);
      expect(status).toMatchObject({ running: false, paused: false });
      expect((await mcpTool(key, "resume_timer")).isError).toBe(true);
      expect((await mcpTool(key, "pause_timer")).isError).toBe(true);
    }
  });

  it("switch saves one entry and starts the next timer", async () => {
    const { account, clientId, otherId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId, description: "Design" });
    await age(account, 45);

    const switched = await mcpTool(key, "switch_timer", {
      clientId: otherId,
      description: "Møde",
    });
    expect(switched.data).toMatchObject({
      saved: { clientId, hours: "0.75", description: "Design" },
      timer: { running: true, clientId: otherId, elapsedHours: 0 },
    });
    expect(await entriesOf(account)).toHaveLength(1);
    expect(await activeSessions(account)).toHaveLength(1);
  });

  it("two switches at once save the time once", async () => {
    const { account, clientId, otherId, key } = await setup();
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);
    await Promise.all([
      mcpTool(key, "switch_timer", { clientId: otherId }),
      mcpTool(key, "switch_timer", { clientId: otherId }),
    ]);
    expect(await entriesOf(account)).toHaveLength(1);
    expect(await activeSessions(account)).toHaveLength(1);
  });

  it("a switch to an unknown client leaves the timer running", async () => {
    const { account, clientId, key } = await setup();
    const stranger = await seedAccount();
    const foreignClient = await createClientRow(stranger);
    await mcpTool(key, "start_timer", { clientId });
    await age(account, 60);
    const result = await mcpTool(key, "switch_timer", {
      clientId: foreignClient,
    });
    expect(result.isError).toBe(true);
    expect(await entriesOf(account)).toHaveLength(0);
    expect((await rowOf(account))?.isRunning).toBe(true);
  });
});
