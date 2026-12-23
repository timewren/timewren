import { beforeEach, describe, expect, it, vi } from "vitest";

// Stabilitetsvagtens fund handler om enkelte brugeres data. De går til
// Discord og /admin/stabilitet, ikke til fejlsporingen (Sentry/Fejlspor),
// hvor de blev ét issue pr. bruger. Kun en detektor, der selv fejler, er en
// fejl i koden og rapporteres.

const sentry = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureEvent: vi.fn(),
  captureMessage: vi.fn(),
}));
vi.mock("@sentry/nextjs", () => sentry);

const discord = vi.hoisted(() => ({ sendAdminDiscordEmbed: vi.fn() }));
vi.mock("@/lib/notifications/admin", () => discord);

vi.mock("@/lib/realtime", () => ({
  getRealtimeStatus: () => ({ enabled: false, configured: false }),
  probeRealtime: async () => null,
}));
vi.mock("@/lib/timer/client-liveness", () => ({
  runawayWatchReady: () => false,
}));

const queries = vi.hoisted(() => {
  const empty = async () => [];
  return {
    queryClientChanges: vi.fn(empty),
    queryClientVersions: vi.fn(empty),
    queryCronFirstMissed: vi.fn(async () => new Map()),
    queryCronLastRuns: vi.fn(empty),
    queryCronRecentRuns: vi.fn(empty),
    queryDateMismatch: vi.fn(empty),
    queryDuplicatePairs: vi.fn(empty),
    queryHoursMismatch: vi.fn(empty),
    queryLastWatchRun: vi.fn(async () => null),
    queryPrepaidPackages: vi.fn(empty),
    queryRunningTimers: vi.fn(empty),
    querySessionOverlapPairs: vi.fn(empty),
    querySignalCounts: vi.fn(empty),
    queryStaleClientContext: vi.fn(async () => ({})),
    queryTimeChanges: vi.fn(empty),
    queryZombieClears: vi.fn(empty),
  };
});
vi.mock("../queries", () => queries);

// Måler på den rigtige database (db-pressure.dbtest.ts).
vi.mock("../db-pressure", () => ({
  sampleDbPressure: async () => ({
    busyConnections: 0,
    waitingForLock: 0,
    longestTransactionSeconds: 0,
    poolMax: 10,
  }),
}));

import { runStabilityWatch } from "../run";

/** Drizzle-kæder: insert…returning giver et id, alt andet tomt. */
function chain(result: unknown): unknown {
  const target = () => {};
  return new Proxy(target, {
    get(_t, prop) {
      if (prop === "then") {
        return (resolve: (v: unknown) => void) => resolve(result);
      }
      return () => chain(result);
    },
  });
}

function fakeDb() {
  return {
    select: () => chain([]),
    selectDistinct: () => chain([]),
    insert: () => chain([{ id: "finding-1" }]),
    update: () => chain(undefined),
    query: {
      adminSettings: {
        findMany: async () => [
          { id: "discord_webhook_url", value: "https://discord.test/hook" },
        ],
      },
    },
  } as never;
}

// En timer-post med flere timer end slut − start: et advarsels-fund.
const mismatchRow = {
  entryId: "entry-1",
  userId: "user-1",
  organizationId: "org-1",
  source: "timer",
  hours: 3,
  startTime: new Date("2026-12-15T09:00:00Z"),
  endTime: new Date("2026-12-15T10:00:00Z"),
  hasSegments: false,
  timerOrigin: true,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stabilitetsvagten og fejlsporingen", () => {
  it("sender et datafund til Discord, men ikke til fejlsporingen", async () => {
    queries.queryHoursMismatch.mockResolvedValueOnce([mismatchRow] as never);

    const summary = await runStabilityWatch(fakeDb(), {
      now: new Date("2026-12-15T12:00:00Z"),
    });

    expect(summary.failed).toEqual([]);
    expect(discord.sendAdminDiscordEmbed).toHaveBeenCalledOnce();
    expect(sentry.captureEvent).not.toHaveBeenCalled();
    expect(sentry.captureMessage).not.toHaveBeenCalled();
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it("rapporterer en detektor, der selv fejler, ét issue pr. detektor", async () => {
    queries.queryDateMismatch.mockRejectedValueOnce(
      new Error('column "date_str" does not exist'),
    );

    const summary = await runStabilityWatch(fakeDb(), {
      now: new Date("2026-12-15T12:00:00Z"),
    });

    expect(summary.failed).toEqual([
      { detector: "date_mismatch", error: 'column "date_str" does not exist' },
    ]);
    expect(sentry.captureException).toHaveBeenCalledOnce();
    expect(sentry.captureException.mock.calls[0][1]).toMatchObject({
      tags: { route: "stability-watch", detector: "date_mismatch" },
      fingerprint: ["stability-detector-failed", "date_mismatch"],
    });
  });
});
