import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connections: [] as { id: string; userId: string; lastSynced: Date | null }[],
  sync: vi.fn(),
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_: string, handler: unknown) => handler,
}));
vi.mock("@/lib/db", () => ({
  db: {
    query: { calendarConnections: { findMany: async () => mocks.connections } },
    update: () => ({ set: () => ({ where: async () => {} }) }),
  },
}));
vi.mock("@/lib/integrations/google-calendar", () => ({
  syncCalendarEvents: mocks.sync,
}));
vi.mock("@/lib/integrations/icloud-calendar", () => ({
  syncICloudCalendars: vi.fn(),
}));
vi.mock("@/lib/integrations/outlook-calendar", () => ({
  OUTLOOK_PROVIDER: "outlook",
  syncOutlookCalendar: vi.fn(),
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));

import { GET } from "./route";

const START = new Date("2026-12-22T10:00:00Z").getTime();
const run = async () =>
  (await GET(
    new Request("http://localhost/api/cron/calendar-sync"),
  )) as unknown as {
    itemsProcessed: number;
    metadata: { remaining: number };
  };

describe("calendar-sync cron", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.connections = ["b", "never", "c", "a", "d"].map((id) => ({
      id,
      userId: id,
      provider: "google",
      lastSynced:
        id === "never"
          ? null
          : new Date(START - 3_600_000 + "abcd".indexOf(id) * 60_000),
    }));
    // Every calendar takes 100 seconds.
    mocks.sync.mockImplementation(async (userId: string) => {
      vi.setSystemTime(Date.now() + 100_000);
      const row = mocks.connections.find((c) => c.userId === userId);
      if (row) row.lastSynced = new Date();
      return { success: true, synced: 0, updated: 0 };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mocks.sync.mockReset();
  });

  it("stops in time, and the next run takes the remaining ones", async () => {
    const first = await run();
    expect(mocks.sync.mock.calls.map(([id]) => id)).toEqual([
      "never",
      "a",
      "b",
    ]);
    expect(first).toMatchObject({
      itemsProcessed: 3,
      metadata: { remaining: 2 },
    });

    mocks.sync.mockClear();
    const second = await run();
    expect(mocks.sync.mock.calls.map(([id]) => id)).toEqual(["c", "d"]);
    expect(second.metadata.remaining).toBe(0);
  });
});
