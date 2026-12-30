import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  api: {} as Record<string, (...args: never[]) => Promise<unknown>>,
}));
vi.mock("@/lib/alunta", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/alunta")>()),
  alunta: {
    subscriptions: new Proxy(
      {},
      {
        get:
          (_t, name: string) =>
          (...args: never[]) =>
            holder.api[name](...args),
      },
    ),
    invoices: { list: (...args: never[]) => holder.api.listInvoices(...args) },
  },
}));
const notifyAdmin = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin }));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));

import {
  cancelPlanAndSeats,
  keepSeats,
  loadSeatAddOns,
  paidExtraSeats,
  previewCancellation,
  reactivatePlanAndSeats,
  seatAddOnStatus,
} from "../seat-addons";
import { BASE_PLAN, FakeAlunta, SEATS_PLAN } from "./fake-alunta";

const owner = {
  id: "row-1",
  userId: "user-1",
  organizationId: "org-1",
  aluntaSubscriptionId: "base",
  aluntaCustomerId: "cust-1",
};
/** Andre rækker, databasen finder med samme ejer eller Alunta-kunde. */
let others: {
  aluntaSubscriptionId: string | null;
  aluntaCustomerId?: string | null;
  organizationId: string | null;
}[];
/** Tabellen verification i hukommelsen. */
let stops: Map<string, { id: string; identifier: string; value: string }>;
let stopsFail = false;
let markFails = false;
const param = (where: SQL) => new PgDialect().sqlToQuery(where).params[0];
const db = {
  query: {
    subscriptions: { findMany: async () => others },
    verifications: {
      findMany: async ({ where }: { where: SQL }) => {
        if (stopsFail) throw new Error("databasen svarer ikke");
        const { params } = new PgDialect().sqlToQuery(where);
        // Ventende stop slås op på id og art, resten på planen.
        const kind = params.find((p) => String(p).endsWith(":%"));
        return [...stops.values()].filter((r) =>
          kind
            ? params.includes(r.id) &&
              r.value.startsWith(String(kind).slice(0, -1))
            : r.identifier === params[0],
        );
      },
      findFirst: async () => undefined,
    },
  },
  insert: () => ({
    values: (row: { id: string; identifier: string; value: string }) => ({
      onConflictDoUpdate: async () => {
        if (stopsFail) throw new Error("databasen svarer ikke");
        stops.set(row.id, row);
      },
    }),
  }),
  // Kun automatiske stop ændres (leaveEmptySeatsStopped); her er ingen.
  update: () => ({
    set: () => ({
      where: async () => {
        if (markFails) throw new Error("databasen svarer ikke");
      },
    }),
  }),
  delete: () => ({
    where: async (where: SQL) => void stops.delete(param(where) as string),
  }),
} as never;

const SOLO_PLAN = "plan-solo-monthly";
const BUSINESS_PLAN = "plan-business-monthly";
const BUSINESS_SEATS = "plan-business-seats";

let fake: FakeAlunta;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00Z") });
  vi.stubEnv("ALUNTA_PLAN_MONTHLY", SOLO_PLAN);
  vi.stubEnv("ALUNTA_PLAN_TEAM_MONTHLY", BASE_PLAN);
  vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", SEATS_PLAN);
  vi.stubEnv("ALUNTA_PLAN_BUSINESS_MONTHLY", BUSINESS_PLAN);
  vi.stubEnv("ALUNTA_PLAN_BUSINESS_SEATS", BUSINESS_SEATS);
  vi.spyOn(console, "error").mockImplementation(() => {});
  notifyAdmin.mockClear();
  others = [];
  stops = new Map();
  stopsFail = false;
  markFails = false;
  fake = new FakeAlunta(new Date());
  holder.api = fake.api as never;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const advance = (days: number) => {
  fake.advance(days);
  vi.setSystemTime(fake.now);
};
const cancel = () => cancelPlanAndSeats(db, owner, "base");
const reactivate = (canceledAt = new Date(), includeSeats = true) =>
  reactivatePlanAndSeats(db, owner, "base", canceledAt, { includeSeats });
const status = () => seatAddOnStatus(db, owner, new Date());

describe("kundens egen opsigelse stopper begge fornyelser", () => {
  it.each([
    ["samme dato", { paidDays: 20 }, { paidDays: 20 }],
    ["pladserne slutter først", { paidDays: 25 }, { paidDays: 5 }],
    ["planen slutter først", { paidDays: 5 }, { paidDays: 25 }],
    [
      "årlig plan, månedlige pladser",
      { paidDays: 300, months: 12 },
      { paidDays: 12, months: 1 },
    ],
    [
      "månedlig plan, årlige pladser",
      { paidDays: 12, months: 1 },
      { paidDays: 300, months: 12 },
    ],
  ])(
    "%s: hver del løber sin betalte periode ud uden nye træk",
    async (_n, plan, seats) => {
      fake.add("base", { plan: BASE_PLAN, ...plan });
      fake.add("seats", { quantity: 3, ...seats });
      const preview = await previewCancellation(db, owner, "base");
      expect(preview).toEqual({
        planEndsAt: new Date(fake.inDays(plan.paidDays)),
        seats: [
          {
            quantity: 3,
            endsAt: new Date(fake.inDays(seats.paidDays)),
            usableAfterPlan: true,
          },
        ],
      });
      expect(fake.writes).toEqual([]);

      expect(await cancel()).toMatchObject({ ok: true, needsReview: false });
      expect(fake.writes).toEqual(["cancel:seats", "cancel:base"]);
      expect(fake.sub("base").end_date).toBe(preview.planEndsAt?.toISOString());
      expect(fake.sub("seats").end_date).toBe(
        preview.seats[0].endsAt?.toISOString(),
      );

      advance(800);
      expect(fake.charges).toEqual([]);
      expect(notifyAdmin).not.toHaveBeenCalled();
    },
  );

  it("uden ekstra pladser opsiges kun planen", async () => {
    fake.add("base", { plan: BASE_PLAN });
    expect(await cancel()).toMatchObject({ ok: true, needsReview: false });
    expect(fake.writes).toEqual(["cancel:base"]);
  });

  it.each([
    ["Solo kan ikke have pladser", SOLO_PLAN, false, 0],
    ["Team kan have fået pladser imens", BASE_PLAN, true, 1],
  ])(
    "kan listen ikke læses efter opsigelsen: %s",
    async (_n, plan, seatsUnconfirmed, alarms) => {
      fake.add("base", { plan });
      fake.before("cancel", "base", () => fake.failOnce("list"));
      expect(await cancel()).toMatchObject({ ok: true, seatsUnconfirmed });
      expect(fake.sub("base").status).toBe("under_cancellation");
      expect(notifyAdmin).toHaveBeenCalledTimes(alarms);
    },
  );

  it("pladser, der allerede er opsagt, røres ikke igen", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats");
    await fake.api.cancel("seats");
    fake.writes = [];
    expect(await cancel()).toMatchObject({ ok: true });
    expect(fake.writes).toEqual(["cancel:base"]);
  });

  it("en gentaget opsigelse ændrer intet", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats");
    await cancel();
    const ends = [fake.sub("base").end_date, fake.sub("seats").end_date];
    fake.writes = [];
    expect(await cancel()).toMatchObject({
      ok: true,
      plan: { end_date: ends[0] },
    });
    expect(fake.writes).toEqual([]);
    expect([fake.sub("base").end_date, fake.sub("seats").end_date]).toEqual(
      ends,
    );
  });

  it("opsagt af en anden mellem opslag og opsigelse (422) er i orden", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats");
    fake.before("cancel", "seats", () => {
      Object.assign(fake.sub("seats"), {
        status: "under_cancellation",
        end_date: fake.inDays(10),
      });
    });
    expect(await cancel()).toMatchObject({ ok: true });
    expect(fake.writes).toEqual(["cancel:base"]);
  });

  it("fornyes pladserne mellem opslag og opsigelse, kommer der ikke flere træk", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    fake.add("seats", { paidDays: 0 });
    fake.before("cancel", "seats", () => fake.renew("seats"));
    expect(await cancel()).toMatchObject({ ok: true });
    expect(fake.sub("seats").end_date).toBe("2027-02-01T12:00:00.000Z");
    advance(400);
    expect(fake.charges).toHaveLength(1);
  });

  it("422, uden at pladserne er opsagt, er en fejl", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats");
    fake.failOnce("cancel", "seats", 422);
    expect(await cancel()).toMatchObject({ ok: false, failed: "seats" });
    expect(fake.writes).toEqual([]);
  });
});

describe("delvis fejl og nyt forsøg", () => {
  beforeEach(() => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats-a", { quantity: 2 });
    fake.add("seats-b", { quantity: 1 });
  });

  it("fejler opslaget, er intet opsagt", async () => {
    fake.failOnce("list");
    expect(await cancel()).toEqual({
      ok: false,
      failed: "lookup",
      seatsStopped: 0,
    });
    expect(fake.writes).toEqual([]);
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });

  it("fejler pladserne, opsiges planen ikke, og næste forsøg gør resten", async () => {
    fake.failOnce("cancel", "seats-a");
    expect(await cancel()).toEqual({
      ok: false,
      failed: "seats",
      seatsStopped: 1,
    });
    expect(fake.writes).toEqual(["cancel:seats-b"]);
    expect(await cancel()).toMatchObject({ ok: true });
    expect(fake.writes).toEqual([
      "cancel:seats-b",
      "cancel:seats-a",
      "cancel:base",
    ]);
  });

  it("fejler planen, meldes pladserne som stoppet, også ved næste fejl", async () => {
    fake.failOnce("cancel", "base");
    fake.failOnce("cancel", "base");
    const failed = { ok: false, failed: "plan", seatsStopped: 3 };
    expect(await cancel()).toEqual(failed);
    expect(await cancel()).toEqual(failed);
    expect(await cancel()).toMatchObject({ ok: true });
    expect(fake.writes).toHaveLength(3);
  });

  it("alarmen har kun tekniske id'er", async () => {
    fake.failOnce("cancel", "seats-a");
    await cancel();
    expect(notifyAdmin.mock.calls).toEqual([
      [
        "subscription_mismatch",
        {
          reason: expect.stringMatching(/Række: row-1\. Alunta: seats-a\.$/),
        },
      ],
    ]);
  });
});

describe("kun denne plans kendte pladser røres", () => {
  beforeEach(() => fake.add("base", { plan: BASE_PLAN }));

  it("en ukendt plan meldes til admin og opsiges ikke", async () => {
    fake.add("ukendt", { plan: "plan-andet" });
    expect(await cancel()).toMatchObject({ ok: true, needsReview: true });
    expect(fake.sub("ukendt").status).toBe("active");
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });

  it("pladser fra en anden organisation hos samme Alunta-kunde springes over", async () => {
    others = [{ aluntaSubscriptionId: "base-2", organizationId: "org-2" }];
    fake.add("base-2", { plan: BASE_PLAN, externalId: "org-2" });
    fake.add("seats-2", { externalId: "org-2" });
    expect(await cancel()).toMatchObject({ ok: true, needsReview: false });
    expect(fake.writes).toEqual(["cancel:base"]);
  });

  it.each([
    ["uden eksternt id", null],
    ["på ejerens bruger-id", "user-1"],
  ])(
    "pladser %s er kun entydige, når ejeren har én plan",
    async (_n, externalId) => {
      fake.add("seats", { externalId });
      others = [{ aluntaSubscriptionId: "base-2", organizationId: "org-2" }];
      expect(await loadSeatAddOns(db, owner)).toMatchObject({
        renewing: [],
        unclear: [{ uuid: "seats" }],
      });
      others = [];
      expect(await loadSeatAddOns(db, owner)).toMatchObject({
        renewing: [{ uuid: "seats" }],
        unclear: [],
      });
    },
  );

  it("deler to organisationer Alunta-kunde, beviser kundens id ikke, hvis pladserne er", async () => {
    others = [
      {
        aluntaSubscriptionId: "base-2",
        aluntaCustomerId: "cust-1",
        organizationId: "org-2",
      },
    ];
    const seat = fake.add("seats", { externalId: null });
    if (seat.customer) seat.customer.external_customer_id = "org-1";
    expect(await cancel()).toMatchObject({ ok: true, needsReview: true });
    expect(fake.writes).toEqual(["cancel:base"]);
  });

  it("et abonnement, en anden konto er knyttet til, er ikke ukendt", async () => {
    others = [{ aluntaSubscriptionId: "base-2", organizationId: "org-2" }];
    fake.add("base-2", { plan: BASE_PLAN, externalId: null });
    expect(await cancel()).toMatchObject({ ok: true, needsReview: false });
    expect(notifyAdmin).not.toHaveBeenCalled();
  });

  it("er planen slut, stoppes kun pladserne", async () => {
    fake.add("seats");
    expect(await cancelPlanAndSeats(db, owner, null)).toMatchObject({
      ok: true,
      plan: null,
    });
    expect(fake.writes).toEqual(["cancel:seats"]);
  });
});

describe("genoptagelse", () => {
  beforeEach(() => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    fake.add("seats", { quantity: 3, paidDays: 5 });
  });

  it("før slutdatoerne fortsætter både plan og pladser", async () => {
    await cancel();
    expect(await reactivate()).toEqual({
      ok: true,
      seatsUnknown: false,
      seatsFailed: 0,
      seatsGone: 0,
    });
    expect(fake.sub("base").status).toBe("active");
    expect(fake.sub("seats").status).toBe("active");
    expect(fake.writes.slice(2)).toEqual(["resume:base", "resume:seats"]);
  });

  it("er pladserne sluttet først, fortsætter planen, og pladserne skal købes igen", async () => {
    await cancel();
    const canceledAt = new Date();
    advance(6);
    expect(await reactivate(canceledAt)).toEqual({
      ok: true,
      seatsUnknown: false,
      seatsFailed: 0,
      seatsGone: 3,
    });
    expect(fake.sub("seats").status).toBe("cancelled");
  });

  it("er planen sluttet først, genoptages pladserne ikke", async () => {
    fake.sub("base").current_period_end = fake.inDays(2);
    await cancel();
    advance(3);
    expect(await reactivate()).toEqual({ ok: false, seatsMayRenew: false });
    expect(fake.sub("seats").status).toBe("under_cancellation");
  });

  it("fejler pladserne, siges det, og næste forsøg tager kun dem", async () => {
    await cancel();
    fake.failOnce("resume", "seats");
    expect(await reactivate()).toMatchObject({ ok: true, seatsFailed: 3 });
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
    expect(await status()).toMatchObject({ renewing: 0, resumable: 3 });
    expect(await keepSeats(db, owner)).toBe("resumed");
    expect(fake.sub("seats").status).toBe("active");
  });

  it("fejler planen, røres pladserne ikke", async () => {
    await cancel();
    fake.writes = [];
    fake.failOnce("resume", "base");
    expect(await reactivate()).toEqual({ ok: false, seatsMayRenew: false });
    expect(fake.writes).toEqual([]);
  });

  it.each([
    ["Alunta", () => fake.failOnce("list")],
    [
      "sporet",
      () => {
        stopsFail = true;
      },
    ],
  ])(
    "kan pladsernes status ikke læses (%s), fortsætter kun planen, og det siges",
    async (_n, fail) => {
      await cancel();
      fake.writes = [];
      fail();
      expect(await reactivate()).toEqual({
        ok: true,
        seatsUnknown: true,
        seatsFailed: 0,
        seatsGone: 0,
      });
      expect(fake.writes).toEqual(["resume:base"]);
      expect(notifyAdmin).toHaveBeenCalledTimes(1);
    },
  );

  it("kan valget om pladserne ikke gemmes, røres planen ikke, og næste forsøg lykkes", async () => {
    await cancel();
    fake.writes = [];
    markFails = true;
    expect(await reactivate()).toEqual({
      ok: false,
      seatsMayRenew: false,
      notSaved: true,
    });
    expect(fake.writes).toEqual([]);
    markFails = false;
    expect(await reactivate()).toMatchObject({ ok: true });
    expect(fake.writes).toContain("resume:base");
  });

  it("kan det ikke gemmes, at tomme pladser ikke må fortsætte, gennemføres opsigelsen, og admin får besked", async () => {
    markFails = true;
    expect(await cancel()).toMatchObject({ ok: true });
    expect(fake.sub("base").status).toBe("under_cancellation");
    expect(notifyAdmin).toHaveBeenCalled();
  });

  it("erstattede pladser og pladser opsagt i portalen genoptages ikke", async () => {
    fake.add("nye", { quantity: 5, replaces: ["seats"] });
    await fake.api.cancel("seats");
    await cancel();
    fake.writes = [];
    await reactivate();
    expect(fake.writes).toEqual(["resume:base", "resume:nye"]);

    await fake.api.cancel("nye");
    fake.sub("nye").end_reason = "customer_cancellation";
    fake.writes = [];
    expect(await reactivate()).toMatchObject({ seatsFailed: 0, seatsGone: 5 });
    expect(fake.writes).toEqual([]);
  });
});

describe("paidExtraSeats", () => {
  const all = () => [...fake.subs.values()];
  it("tæller opsagte pladser til deres slutdato", async () => {
    fake.add("base", { plan: BASE_PLAN, quantity: 1 });
    fake.add("seats", { quantity: 3, paidDays: 10 });
    await fake.api.cancel("seats");
    expect(paidExtraSeats(all(), new Date(fake.inDays(9)))).toBe(3);
    expect(paidExtraSeats(all(), new Date(fake.inDays(11)))).toBe(0);
  });

  it.each([
    ["erstattet: kun det nye antal", ["gamle"], 2],
    ["særskilt køb: begge", [], 7],
    ["ukendt sammenhæng: det største", null, 5],
  ])("%s", async (_n, replaces, seats) => {
    fake.add("gamle", { quantity: 5 });
    fake.add("nye", { quantity: 2, replaces });
    await fake.api.cancel("gamle");
    expect(paidExtraSeats(all())).toBe(seats);
  });

  it("ubetalte pladser tæller ikke", async () => {
    fake.add("seats", { quantity: 3 });
    await fake.api.cancel("seats");
    fake.sub("seats").end_reason = "payment_failure";
    expect(paidExtraSeats(all())).toBe(0);
  });
});

describe("erstattede tilkøb genoptages og tælles aldrig igen", () => {
  it("uden metadata genoptages ingen af flere opsagte tilkøb", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("old", { quantity: 3, paidDays: 90 });
    await fake.api.cancel("old");
    fake.add("new", { quantity: 5, paidDays: 20, replaces: null });
    await cancel();
    const result = await reactivate();
    expect(result).toMatchObject({ ok: true, seatsFailed: 0 });
    expect(fake.sub("base").status).toBe("active");
    expect(fake.sub("old").status).toBe("under_cancellation");
    expect(fake.sub("new").status).toBe("under_cancellation");
    // Kunden får at vide, at pladserne ikke fortsætter
    expect(result.ok && result.seatsGone).toBeGreaterThan(0);
  });

  it("et enkelt tilkøb uden metadata genoptages stadig", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3, replaces: null });
    await cancel();
    await reactivate();
    expect(fake.sub("seats").status).toBe("active");
  });

  it("et årligt tilkøb, som et månedligt erstattede, vender ikke tilbage", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 200, months: 12 });
    fake.add("yearly", { quantity: 3, paidDays: 150, months: 12 });
    await fake.api.cancel("yearly");
    fake.add("monthly", { quantity: 5, paidDays: 10, replaces: ["yearly"] });
    await cancel();
    advance(15);
    expect(paidExtraSeats([...fake.subs.values()])).toBe(0);
    expect(await status()).toMatchObject({ ending: [], resumable: 0 });
    await reactivate();
    expect(fake.sub("yearly").status).toBe("under_cancellation");
  });

  it("slutter pladserne før et nyt forsøg, siges det stadig", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 30 });
    fake.add("seats", { quantity: 3, paidDays: 5 });
    await cancel();
    fake.failOnce("resume", "seats");
    expect(await reactivate()).toMatchObject({ seatsFailed: 3 });
    advance(6);
    expect(
      await reactivatePlanAndSeats(db, owner, "base", null, {
        includeSeats: true,
      }),
    ).toMatchObject({ ok: true, seatsFailed: 0, seatsGone: 3 });
  });
});

describe("pladser genoptages kun med bevis", () => {
  /** Team til Virksomhed: de gamle pladser står kun på den nye plan. */
  const upgrade = async () => {
    fake.add("team", { plan: BASE_PLAN });
    fake.add("team-seats", { quantity: 3, paidDays: 90, months: 12 });
    fake.add("base", {
      plan: BUSINESS_PLAN,
      replaces: ["team", "team-seats"],
      paidDays: 30,
    });
    await fake.api.cancel("team");
    await fake.api.cancel("team-seats");
  };
  const statusOf = (uuid: string) => fake.sub(uuid).status;

  it("opgradering uden nye pladser: de gamle vender ikke tilbage", async () => {
    await upgrade();
    await cancel();
    await reactivate();
    expect(statusOf("base")).toBe("active");
    expect(statusOf("team-seats")).toBe("under_cancellation");
    advance(100);
    expect(fake.charges.some((c) => c.uuid === "team-seats")).toBe(false);
  });

  it("opgradering med nye pladser: kun de nye fortsætter", async () => {
    await upgrade();
    fake.add("new-seats", { plan: BUSINESS_SEATS, quantity: 2 });
    await cancel();
    await reactivate();
    expect(statusOf("new-seats")).toBe("active");
    expect(statusOf("team-seats")).toBe("under_cancellation");
  });

  it("efter en opgradering vises Behold pladserne ikke, de gamle tælles ikke, og serveren afviser", async () => {
    await upgrade();
    expect(await status()).toMatchObject({ ending: [], resumable: 0 });
    expect(paidExtraSeats([...fake.subs.values()])).toBe(0);
    expect(await keepSeats(db, owner)).toBe("not_allowed");
    expect(statusOf("team-seats")).toBe("under_cancellation");
  });

  it("en opgradering uden metadata: pladser fra en anden plantype genoptages ikke", async () => {
    fake.add("base", { plan: BUSINESS_PLAN, replaces: null });
    fake.add("team-seats", { quantity: 3 });
    await cancel();
    await reactivate();
    expect(statusOf("team-seats")).toBe("under_cancellation");
    expect(await status()).toMatchObject({ resumable: 0 });
  });

  it("nedgraderes planen uden om appen, følger Virksomheds pladser ikke med", async () => {
    fake.add("base", { plan: BUSINESS_PLAN });
    fake.add("seats", { plan: BUSINESS_SEATS, quantity: 3 });
    await cancel();
    fake.sub("base").plan = { uuid: BASE_PLAN, name: "Team" };
    await reactivate();
    expect(statusOf("seats")).toBe("under_cancellation");
  });

  it("nyt interval på planen ændrer ikke, hvilke pladser der hører til", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    fake.add("seats", { quantity: 3, paidDays: 5 });
    fake.sub("base").interval = 12;
    fake.sub("base").current_period_end = fake.inDays(365);
    await cancel();
    expect(await reactivate()).toMatchObject({ seatsGone: 0 });
    expect(statusOf("seats")).toBe("active");
  });

  it("pladser opsagt før planen genoptages ikke med den", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3 });
    await fake.api.cancel("seats");
    await cancel();
    const before = await status();
    expect(await reactivate()).toMatchObject({ ok: true });
    expect(statusOf("base")).toBe("active");
    expect(statusOf("seats")).toBe("under_cancellation");
    expect(await reactivate()).toMatchObject({ ok: true, seatsGone: 3 });
    expect(before).toMatchObject({
      onReactivate: {
        continuing: null,
        leftOut: [{ quantity: 3, endsAt: new Date(fake.inDays(10)) }],
      },
    });
    expect(await status()).toMatchObject({ resumable: 0 });
  });

  it("to opsagte tilkøb: ingen genoptages, og begge vises før genaktivering", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats-a", { quantity: 2, paidDays: 5 });
    fake.add("seats-b", { quantity: 1, paidDays: 8 });
    await cancel();
    const before = await status();
    const result = await reactivate();
    expect([statusOf("seats-a"), statusOf("seats-b")]).toEqual([
      "under_cancellation",
      "under_cancellation",
    ]);
    expect(result).toMatchObject({ ok: true, seatsGone: 3 });
    expect(before.onReactivate.continuing).toBeNull();
    expect(before.onReactivate.leftOut).toHaveLength(2);
  });

  it("dobbelttryk på fortryd genoptager hver del én gang og melder det samme", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3 });
    await cancel();
    fake.writes = [];
    const both = await Promise.all([reactivate(), reactivate()]);
    const again = await reactivate();
    for (const result of [...both, again]) {
      expect(result).toMatchObject({ ok: true, seatsFailed: 0, seatsGone: 0 });
    }
    expect(fake.writes.sort()).toEqual(["resume:base", "resume:seats"]);
  });

  it("opsig, fortryd, opsig: sporet følger den seneste opsigelse", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 5 });
    fake.add("seats", { quantity: 3, paidDays: 5 });
    await cancel();
    await reactivate();
    expect([...stops.values()]).toMatchObject([{ value: "keep:org-1" }]);
    advance(10);
    // Support opsiger pladserne, og kunden derefter planen
    await fake.api.cancel("seats");
    await cancel();
    await reactivate();
    expect(statusOf("seats")).toBe("under_cancellation");
  });

  it("et gammelt spor gælder ikke en opsigelse med en anden slutdato", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3, paidDays: 5 });
    await cancel();
    await fake.api.resume("seats");
    advance(7);
    await fake.api.cancel("seats");
    await reactivate();
    expect(statusOf("seats")).toBe("under_cancellation");
  });

  it("kan sporet ikke gemmes, gennemføres opsigelsen, men pladserne genoptages ikke", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3 });
    stopsFail = true;
    expect(await cancel()).toMatchObject({ ok: true });
    stopsFail = false;
    expect(await reactivate()).toMatchObject({ ok: true, seatsGone: 3 });
  });

  it("fik kunden ikke at vide, at pladserne følger med, genoptages de ikke, men kan beholdes", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3 });
    await cancel();
    expect(await reactivate(new Date(), false)).toMatchObject({ seatsGone: 3 });
    expect(statusOf("seats")).toBe("under_cancellation");
    expect(await status()).toMatchObject({ resumable: 3 });
  });

  it("pladser stoppet alene følger ikke planen, men kan beholdes bagefter", async () => {
    fake.add("base", { plan: BASE_PLAN });
    fake.add("seats", { quantity: 3 });
    // Planen er opsagt i portalen, og kunden stopper så pladserne her
    await fake.api.cancel("base");
    await cancelPlanAndSeats(db, owner, null);
    expect(await keepSeats(db, owner)).toBe("not_allowed");
    expect(await reactivate()).toMatchObject({ seatsGone: 3 });
    expect(statusOf("seats")).toBe("under_cancellation");
    // Kunne valget ikke gemmes, siges det ikke, at det er på plads.
    const { resume } = fake.api;
    fake.api.resume = async (uuid: string) => {
      stopsFail = true;
      return resume(uuid);
    };
    expect(await keepSeats(db, owner)).toBe("failed");
    expect(notifyAdmin).toHaveBeenCalled();
    stopsFail = false;
    expect(await keepSeats(db, owner)).toBe("resumed");
    expect([...stops.values()]).toMatchObject([{ value: "keep:org-1" }]);
    expect(statusOf("seats")).toBe("active");
  });
});
