import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface LogRow {
  startedAt: Date;
  metadata: Record<string, unknown> | null;
}

const h = vi.hoisted(() => ({
  applied: vi.fn(),
  readLog: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/notifications/admin", () => ({ sendAdminDiscordEmbed: h.send }));
vi.mock("@/lib/db", () => ({
  db: {
    execute: async () => [{ applied: await h.applied() }],
    query: { adminSettings: { findMany: async () => [] } },
    select: () => ({
      // The query itself is tested in route.dbtest.ts.
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => h.readLog() }),
        }),
      }),
    }),
  },
}));

import { GET } from "./route";

const HOUR = 60 * 60_000;
const START = new Date("2026-12-22T20:30:00Z");
const EXPECTED = JSON.parse(
  readFileSync(join(process.cwd(), "drizzle/meta/_journal.json"), "utf8"),
).entries.length as number;

let log: LogRow[] = [];

/** One cron run; like withCronLogging, it adds its own row to the log. */
async function run() {
  const row: LogRow = { startedAt: new Date(), metadata: null };
  log.unshift(row);
  const result = await (
    GET as unknown as (
      r: Request,
    ) => Promise<{ itemsFailed: number; metadata: Record<string, unknown> }>
  )(new Request("http://localhost/api/cron/migration-drift"));
  row.metadata = result.metadata;
  return result;
}

/** `hours` hourly runs; returns how many messages they sent. */
async function runHours(hours: number) {
  const before = h.send.mock.calls.length;
  for (let i = 0; i < hours; i++) {
    await run();
    vi.advanceTimersByTime(HOUR);
  }
  return h.send.mock.calls.length - before;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.stubEnv("ADMIN_DISCORD_WEBHOOK_URL", "https://discord.test/webhook");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  log = [];
  h.readLog.mockImplementation(() => log);
  h.send.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("/api/cron/migration-drift", () => {
  it("equal: logs the state and sends nothing", async () => {
    h.applied.mockReturnValue(EXPECTED);
    expect(await run()).toMatchObject({
      itemsFailed: 0,
      metadata: { expected: EXPECTED, applied: EXPECTED, drift: 0 },
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("behind: red alarm every hour", async () => {
    h.applied.mockReturnValue(EXPECTED - 1);
    expect(await runHours(3)).toBe(3);
    const embed = h.send.mock.calls[2][0];
    expect(embed.color).toBe(0xef4444);
    expect(embed.description).toContain("BAGUD");
    expect(embed.description).toContain("kolonner der ikke findes");
    expect(log[0].metadata).toMatchObject({ drift: 1 });
  });

  it("query error: red alarm every hour", async () => {
    h.applied.mockRejectedValue(new Error("connection refused"));
    expect(await runHours(3)).toBe(3);
    const embed = h.send.mock.calls[2][0];
    expect(embed.color).toBe(0xef4444);
    expect(embed.description).toContain("connection refused");
    expect(log[0].metadata).toMatchObject({ queryError: "connection refused" });
  });

  it("ahead under 24 hours: logged in every run, nothing sent", async () => {
    // Two days in step beforehand must not count towards the age.
    h.applied.mockReturnValue(EXPECTED);
    await runHours(48);
    const aheadFrom = new Date();
    h.applied.mockReturnValue(EXPECTED + 2);
    expect(await runHours(24)).toBe(0);
    for (const row of log.slice(0, 24)) {
      expect(row.metadata).toMatchObject({
        drift: -2,
        aheadSince: aheadFrom.toISOString(),
        aheadNoticeSent: false,
      });
    }
  });

  it("ahead over 24 hours: one calm message a day", async () => {
    h.applied.mockReturnValue(EXPECTED + 2);
    expect(await runHours(24)).toBe(0);
    expect(await runHours(1)).toBe(1);
    expect(await runHours(23)).toBe(0);
    expect(await runHours(1)).toBe(1);

    const embed = h.send.mock.calls[0][0];
    expect(embed.color).not.toBe(0xef4444);
    expect(embed.title).not.toContain("🚨");
    expect(embed.description).toContain("nyere migrationer");
    expect(embed.description).toContain("forventet");
    expect(embed.description).toContain("længere end normalt");
    expect(embed.description).not.toContain("kolonner");
  });

  it("ahead: a failed query in between does not restart the 24 hours", async () => {
    h.applied.mockReturnValue(EXPECTED + 2);
    await runHours(12);
    h.applied.mockRejectedValueOnce(new Error("timeout"));
    expect(await runHours(1)).toBe(1);
    expect(await runHours(11)).toBe(0);
    expect(await runHours(1)).toBe(1);
  });

  it("ahead: a deploy followed by a new migration between two runs restarts the 24 hours", async () => {
    // The previous image had one migration less, and the database was ahead of
    // it by exactly what this image contains.
    log = [1, 10, 20, 30].map((hours) => ({
      startedAt: new Date(START.getTime() - hours * HOUR),
      metadata: { expected: EXPECTED - 1, applied: EXPECTED, queryError: null },
    }));
    h.applied.mockReturnValue(EXPECTED + 1);
    expect(await runHours(24)).toBe(0);
    expect(await runHours(1)).toBe(1);
  });

  it("ahead: an undelivered message is retried in the next run", async () => {
    h.applied.mockReturnValue(EXPECTED + 2);
    await runHours(24);
    h.send.mockRejectedValueOnce(new Error("Discord 500"));
    expect(await runHours(2)).toBe(2);
    expect(await runHours(22)).toBe(0);
  });

  it("ahead: an unreadable cron log is not an alarm, and the state is kept", async () => {
    h.applied.mockReturnValue(EXPECTED + 2);
    h.readLog.mockRejectedValue(new Error("log unavailable"));
    expect(await run()).toMatchObject({
      metadata: { drift: -2, aheadSince: null, aheadNoticeSent: false },
    });
    expect(h.send).not.toHaveBeenCalled();
  });
});
