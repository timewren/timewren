import { AsyncLocalStorage } from "node:async_hooks";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  call: (async () => {}) as (name: string, args: never[]) => Promise<unknown>,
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
            holder.call(name, args),
      },
    ),
  },
}));
const notifyAdmin = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin }));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));

import {
  cancelPlanAndSeats,
  keepSeats,
  reactivatePlanAndSeats,
} from "../seat-addons";
import { BASE_PLAN, FakeAlunta, SEATS_PLAN } from "./fake-alunta";

/**
 * Opsigelse samtidig med genoptagelse. Hvert kald til Alunta er et skridt, og
 * testen vælger, hvis tur det er, så alle rækkefølger prøves.
 */

const owner = {
  id: "row-1",
  userId: "user-1",
  organizationId: "org-1",
  aluntaSubscriptionId: "base",
  aluntaCustomerId: "cust-1",
};
let stops: Map<string, { id: string; identifier: string }>;
const param = (where: SQL) => new PgDialect().sqlToQuery(where).params[0];
const db = {
  query: {
    subscriptions: { findMany: async () => [] },
    verifications: {
      findMany: async ({ where }: { where: SQL }) =>
        [...stops.values()].filter((r) => r.identifier === param(where)),
    },
  },
  insert: () => ({
    values: (row: { id: string; identifier: string }) => ({
      onConflictDoUpdate: async () => void stops.set(row.id, row),
    }),
  }),
  // Kun automatiske stop ændres (leaveEmptySeatsStopped); her er ingen.
  update: () => ({ set: () => ({ where: async () => {} }) }),
  delete: () => ({
    where: async (where: SQL) => void stops.delete(param(where) as string),
  }),
} as never;

const SOLO_PLAN = "plan-solo-monthly";
type Actor = "resume" | "cancel";
interface Step {
  actor: Actor;
  /** Kaldet, fx "resume:seats". Kundens liste er "list". */
  call: string;
}

let fake: FakeAlunta;
const invoke = (name: string, args: never[]) =>
  (fake.api as never as Record<string, (...a: never[]) => Promise<unknown>>)[
    name
  ](...args);

beforeEach(() => {
  vi.stubEnv("ALUNTA_PLAN_MONTHLY", SOLO_PLAN);
  vi.stubEnv("ALUNTA_PLAN_TEAM_MONTHLY", BASE_PLAN);
  vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", SEATS_PLAN);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const flows = {
  genaktivering: {
    // Hele abonnementet er opsagt i appen
    before: () => cancelPlanAndSeats(db, owner, "base"),
    run: (): Promise<unknown> =>
      reactivatePlanAndSeats(db, owner, "base", new Date(), {
        includeSeats: true,
      }),
  },
  "Behold pladserne": {
    // Kun pladserne er stoppet
    before: () => cancelPlanAndSeats(db, owner, null),
    run: (): Promise<unknown> => keepSeats(db, owner),
  },
};
interface Flow {
  /** Solo har ingen pladser. */
  solo?: boolean;
  before: () => Promise<unknown>;
  run: () => Promise<unknown>;
}

/** Kør begge fra samme udgangspunkt. `pick` siger, hvis tur det er. */
async function race(
  flow: Flow,
  pick: (waiting: Actor[], steps: Step[]) => Actor,
  fail?: (step: Step, steps: Step[]) => boolean,
) {
  notifyAdmin.mockClear();
  stops = new Map();
  fake = new FakeAlunta(new Date());
  fake.add("base", { plan: flow.solo ? SOLO_PLAN : BASE_PLAN, paidDays: 20 });
  if (!flow.solo) fake.add("seats", { quantity: 3, paidDays: 10 });
  holder.call = invoke;
  await flow.before();

  const actor = new AsyncLocalStorage<Actor>();
  const steps: Step[] = [];
  const waiting = new Map<Actor, () => Promise<void>>();
  holder.call = (name, args) =>
    new Promise((resolve, reject) => {
      const who = actor.getStore() as Actor;
      waiting.set(who, async () => {
        const call = name.startsWith("list") ? "list" : `${name}:${args[0]}`;
        const step = { actor: who, call };
        const broken = fail?.(step, steps);
        steps.push(step);
        if (broken) reject(new Error("Alunta svarer ikke"));
        else await invoke(name, args).then(resolve, reject);
      });
    });
  let running = 2;
  const start = <T>(who: Actor, run: () => Promise<T>) =>
    actor.run(who, run).finally(() => {
      running--;
    });
  const both = Promise.all([
    start("resume", flow.run),
    start("cancel", () => cancelPlanAndSeats(db, owner, "base")),
  ]);
  while (running > 0) {
    await new Promise((resolve) => setImmediate(resolve));
    if (waiting.size < running) continue;
    if (running === 0) break;
    const who = pick([...waiting.keys()].sort(), steps);
    const go = waiting.get(who);
    waiting.delete(who);
    await go?.();
  }
  const [resumed, cancelled] = await both;
  return { steps, resumed, cancelled };
}

/** Alle rækkefølger, dybde først: hvert valg prøves med begge, der venter. */
async function everyOrder(
  flow: Flow,
  check: (result: Awaited<ReturnType<typeof race>>) => void,
  fail?: (step: Step, steps: Step[]) => boolean,
): Promise<number> {
  let path: number[] | null = [];
  let count = 0;
  while (path) {
    const chosen: number[] = [];
    const options: number[] = [];
    const prefix: number[] = path;
    const result = await race(
      flow,
      (waiting) => {
        const i = prefix[chosen.length] ?? 0;
        chosen.push(i);
        options.push(waiting.length);
        return waiting[i];
      },
      fail,
    );
    check(result);
    count++;
    let last = chosen.length - 1;
    while (last >= 0 && chosen[last] + 1 >= options[last]) last--;
    path = last < 0 ? null : [...chosen.slice(0, last), chosen[last] + 1];
  }
  return count;
}

const runs = (uuid: string) => fake.sub(uuid).status === "active";
const order = (steps: Step[]) =>
  steps.map((s) => `${s.actor} ${s.call}`).join(", ");

/** Pladserne løber aldrig bag en opsagt plan og trækkes ikke igen. */
function expectNoSeatsBehind(steps: Step[]) {
  if (runs("base")) return;
  expect(runs("seats"), order(steps)).toBe(false);
  fake.advance(400);
  expect(fake.charges, order(steps)).toEqual([]);
}

/** Løb planen, da opsigelsen til sidst læste den? */
function planRanAtLastRead(steps: Step[]): boolean {
  const read = steps.findLastIndex(
    (s) => s.actor === "cancel" && /^(list|get:base)$/.test(s.call),
  );
  const last = steps
    .slice(0, read)
    .findLast((s) => /^(cancel|resume):base$/.test(s.call));
  return last?.call === "resume:base";
}

/** De fire afgørende kald i den rækkefølge, de skete. */
function decisive(steps: Step[]): string | null {
  const resumeAt = steps.findIndex((s) => s.call === "resume:seats");
  const cancelAt = steps.findIndex(
    (s) => s.actor === "cancel" && s.call === "cancel:base",
  );
  if (resumeAt < 0 || cancelAt < 0) return null;
  const readPlan = steps.findIndex(
    (s, i) => i > resumeAt && s.actor === "resume" && s.call === "get:base",
  );
  const readSeats = steps.findIndex(
    (s, i) => i > cancelAt && s.actor === "cancel" && s.call === "list",
  );
  if (readPlan < 0 || readSeats < 0) return null;
  return [
    [resumeAt, "genoptag pladser"],
    [readPlan, "læs plan"],
    [cancelAt, "opsig plan"],
    [readSeats, "læs pladser"],
  ]
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, name]) => name)
    .join(", ");
}

const permutations = (items: string[]): string[][] =>
  items.length < 2
    ? [items]
    : items.flatMap((x) =>
        permutations(items.filter((y) => y !== x)).map((rest) => [x, ...rest]),
      );
/** Hver side skriver, før den læser. Det giver 6 af de 24 rækkefølger. */
const possible = permutations([
  "genoptag pladser",
  "læs plan",
  "opsig plan",
  "læs pladser",
]).filter(
  (p) =>
    p.indexOf("genoptag pladser") < p.indexOf("læs plan") &&
    p.indexOf("opsig plan") < p.indexOf("læs pladser"),
);

it("i ingen mulig rækkefølge læser begge, før den anden har skrevet", () => {
  expect(possible).toHaveLength(6);
  for (const p of possible) {
    const resumeMisses = p.indexOf("læs plan") < p.indexOf("opsig plan");
    const cancelMisses =
      p.indexOf("læs pladser") < p.indexOf("genoptag pladser");
    expect(resumeMisses && cancelMisses).toBe(false);
  }
});

describe.each(Object.entries(flows))("opsigelse under %s", (_name, flow) => {
  it("alle rækkefølger: ingen pladser løber bag en opsagt plan", async () => {
    const seen = new Set<string | null>();
    const count = await everyOrder(flow, ({ steps, resumed, cancelled }) => {
      // Løber planen igen, bekræftes opsigelsen ikke, og det, den anden fane
      // har lovet, holder
      if (planRanAtLastRead(steps)) {
        expect(cancelled.ok, order(steps)).toBe(false);
        expect(resumed, order(steps)).toMatchObject({ ok: true });
        expect(runs("seats"), order(steps)).toBe(
          steps.some((s) => s.call === "resume:seats"),
        );
      }
      seen.add(decisive(steps));
      // Er planen nået at blive genaktiveret igen, siger svaret det
      if (!cancelled.ok) {
        expect(runs("base"), order(steps)).toBe(true);
        // Ingen må få at vide, at pladserne er opsagt, når de løber
        if (runs("seats"))
          expect(cancelled, order(steps)).toMatchObject({ seatsStopped: 0 });
        expect(notifyAdmin.mock.calls.join(), order(steps)).not.toContain(
          "pladser er opsagt",
        );
      }
      expectNoSeatsBehind(steps);
    });
    expect(count).toBeGreaterThan(20);
    // Alle mulige rækkefølger af de fire kald er med
    expect([...seen]).toEqual(
      expect.arrayContaining(possible.map((p) => p.join(", "))),
    );
  });

  it("alle rækkefølger, når planen ikke kan læses igen", async () => {
    await everyOrder(
      flow,
      ({ steps, resumed }) => {
        expectNoSeatsBehind(steps);
        const unread = steps.some(
          (s) => s.actor === "resume" && s.call === "get:base",
        );
        if (!unread || runs("seats")) return;
        expect(resumed, order(steps)).not.toBe("resumed");
        expect(resumed, order(steps)).not.toMatchObject({
          ok: true,
          seatsFailed: 0,
          seatsGone: 0,
        });
      },
      (step, steps) =>
        step.actor === "resume" &&
        step.call === "get:base" &&
        steps.some((s) => s.call === "resume:seats"),
    );
  });

  it("alle rækkefølger, når pladserne ikke kan læses igen: svaret er ærligt", async () => {
    await everyOrder(
      flow,
      ({ steps, cancelled }) => {
        expectNoSeatsBehind(steps);
        expect(cancelled.ok && !cancelled.seatsUnconfirmed, order(steps)).toBe(
          false,
        );
        expect(notifyAdmin).toHaveBeenCalled();
      },
      (step, steps) =>
        step.actor === "cancel" &&
        step.call === "list" &&
        steps.some((s) => s.actor === "cancel"),
    );
  });

  it("kan pladserne ikke stoppes igen, siges det, og admin får besked", async () => {
    // Planen opsiges lige før pladsernes genoptagelse
    const { resumed } = await race(
      flow,
      (waiting, steps) => {
        const resumedPlan =
          flow.run === flows["Behold pladserne"].run
            ? steps.some((s) => s.actor === "resume" && s.call === "list")
            : steps.some((s) => s.call === "resume:base");
        const want = resumedPlan ? "cancel" : "resume";
        return waiting.includes(want) ? want : waiting[0];
      },
      (step) => step.actor === "resume" && step.call === "cancel:seats",
    );
    expect(runs("base")).toBe(false);
    expect([{ ok: false, seatsMayRenew: true }, "may_renew"]).toContainEqual(
      resumed,
    );
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });
});

describe("opsigelse under genaktivering af Solo", () => {
  const flow = { ...flows.genaktivering, solo: true };
  /** Kontrollen efter opsigelsen: kundens liste og derefter planen. */
  const isCheck = (step: Step, steps: Step[]) =>
    step.actor === "cancel" &&
    steps.some((s) => s.actor === "cancel" && s.call === "cancel:base") &&
    steps.filter((s) => s.actor === "cancel" && s.call === "list").length >=
      (step.call === "list" ? 1 : 2);

  it.each([
    ["ingen fejl", []],
    ["listen fejler", ["list"]],
    ["planen kan ikke læses", ["get:base"]],
    ["begge fejler", ["list", "get:base"]],
  ])("alle rækkefølger, %s", async (_n, broken) => {
    await everyOrder(
      flow,
      ({ steps, cancelled }) => {
        if (planRanAtLastRead(steps)) {
          expect(cancelled.ok, order(steps)).toBe(false);
        }
        if (cancelled.ok) {
          // Solo-kunden får intet at vide om pladser
          expect(cancelled.seatsUnconfirmed, order(steps)).toBe(false);
        } else {
          expect(cancelled.failed, order(steps)).toBe("plan");
          expect(notifyAdmin, order(steps)).toHaveBeenCalled();
        }
        if (broken.length === 2) expect(cancelled.ok).toBe(false);
      },
      (step, steps) => broken.includes(step.call) && isCheck(step, steps),
    );
  });
});
