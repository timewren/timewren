import { beforeEach, describe, expect, it, vi } from "vitest";

// Kør handleren direkte (uden CRON_SECRET/cron-log-rækker).
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

type Candidate = { id: string; isTrial: boolean | null; status: string };
type Row = { id: string; userId: string };

const state = vi.hoisted(() => ({
  candidates: [] as Candidate[],
  returned: [] as Row[],
  updates: [] as { set: Record<string, unknown> }[],
  queued: [] as { executor: unknown; row: Row }[],
  inTransaction: false,
  delivered: { sent: 0, skipped: 0, failed: 0, expired: 0 },
  deliverCalls: 0,
}));

vi.mock("@/lib/db", () => {
  const tx = {
    select: () => ({
      from: () => ({ where: () => Promise.resolve(state.candidates) }),
    }),
    update: () => ({
      set: (set: Record<string, unknown>) => ({
        where: () => ({
          returning: () => {
            state.updates.push({ set });
            return Promise.resolve(state.returned);
          },
        }),
      }),
    }),
  };
  return {
    db: {
      tx,
      transaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
        state.inTransaction = true;
        try {
          return await fn(tx);
        } finally {
          state.inTransaction = false;
        }
      },
    },
  };
});

vi.mock("@/lib/billing/trial-expired-notice", () => ({
  queueTrialExpiredNotice: async (executor: unknown, row: Row) => {
    // Køen skal skrives i samme transaktion som nedgraderingen.
    expect(state.inTransaction).toBe(true);
    state.queued.push({ executor, row });
  },
  deliverTrialExpiredNotices: async () => {
    // Afsendelsen sker efter commit, uden for transaktionen.
    expect(state.inTransaction).toBe(false);
    state.deliverCalls++;
    return state.delivered;
  },
}));

import { db } from "@/lib/db";
import { GET } from "./route";

type Result = {
  itemsProcessed: number;
  itemsSucceeded: number;
  itemsFailed?: number;
  metadata?: {
    downgradedToFree: string[];
    mail_sent: number;
    mail_skipped: number;
    mail_retry: number;
    mail_given_up: number;
  };
};
const run = () =>
  (GET as unknown as (r: Request) => Promise<Result>)(
    new Request("http://localhost/api/cron/trial-expire"),
  );

const trial = (id: string): Candidate => ({
  id,
  isTrial: true,
  status: "trialing",
});
const row = (id: string): Row => ({ id, userId: `u-${id}` });

describe("trial-expire cron (reverse trial)", () => {
  beforeEach(() => {
    state.candidates = [];
    state.returned = [];
    state.updates = [];
    state.queued = [];
    state.delivered = { sent: 0, skipped: 0, failed: 0, expired: 0 };
    state.deliverCalls = 0;
  });

  it("gør intet synligt når ingen trials er udløbet, men tømmer stadig køen", async () => {
    const res = await run();
    expect(res.itemsProcessed).toBe(0);
    expect(res.metadata?.downgradedToFree).toEqual([]);
    expect(state.updates).toEqual([]);
    expect(state.queued).toEqual([]);
    // En mail, som en tidligere kørsel ikke fik afleveret, prøves igen.
    expect(state.deliverCalls).toBe(1);
  });

  it("nedgraderer alle udløbne, ubetalte trials — også teams — til Gratis med 3 brugere", async () => {
    state.candidates = [trial("solo"), trial("team-5"), trial("gl-paywall")];
    state.returned = [row("solo"), row("team-5"), row("gl-paywall")];

    const res = await run();

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].set).toMatchObject({
      status: "free",
      planTier: "free",
      isTrial: false,
      seatCount: 1,
      maxSeats: 3,
    });
    expect(res.itemsProcessed).toBe(3);
    expect(res.metadata?.downgradedToFree).toEqual([
      "solo",
      "team-5",
      "gl-paywall",
    ]);
  });

  it("sender aldrig nogen til betalingsmuren (trial_expired)", async () => {
    state.candidates = [trial("team")];
    state.returned = [row("team")];
    await run();
    for (const u of state.updates) {
      expect(u.set.status).not.toBe("trial_expired");
    }
  });

  // #1290: overgangen må ikke ske i stilhed.
  it("sætter en mail i kø for hver nedgraderet prøve, i nedgraderingens transaktion", async () => {
    state.candidates = [
      trial("solo"),
      { id: "gl-paywall", isTrial: false, status: "trial_expired" },
    ];
    state.returned = [row("solo"), row("gl-paywall")];

    await run();

    expect(state.queued.map((q) => q.row)).toEqual([
      row("solo"),
      row("gl-paywall"),
    ]);
    for (const q of state.queued) {
      expect(q.executor).toBe((db as unknown as { tx: unknown }).tx);
    }
  });

  it("ingen prøve-mail, når tidsbegrænset manuel adgang udløber", async () => {
    state.candidates = [
      { id: "manuel", isTrial: false, status: "trialing" },
      trial("prove"),
    ];
    state.returned = [row("manuel"), row("prove")];

    const res = await run();

    // Begge falder til Gratis, kun prøven får mailen.
    expect(res.metadata?.downgradedToFree).toEqual(["manuel", "prove"]);
    expect(state.queued.map((q) => q.row.id)).toEqual(["prove"]);
  });

  it("sætter ingen mail i kø for en række, som en checkout nåede at redde", async () => {
    // Kandidat ved læsningen, men opdateringens filter springer den over.
    state.candidates = [trial("a"), trial("betalt")];
    state.returned = [row("a")];

    await run();

    expect(state.queued.map((q) => q.row.id)).toEqual(["a"]);
  });

  it("melder køens tal: sendt, sprunget over, prøves igen og opgivet", async () => {
    state.candidates = [trial("a")];
    state.returned = [row("a")];
    state.delivered = { sent: 2, skipped: 1, failed: 1, expired: 3 };

    const res = await run();

    // Nedgraderingen står ved magt, selv om en mail fejler.
    expect(res.itemsSucceeded).toBe(1);
    expect(res.itemsFailed).toBe(1);
    expect(res.metadata).toMatchObject({
      mail_sent: 2,
      mail_skipped: 1,
      mail_retry: 1,
      mail_given_up: 3,
    });
  });
});
