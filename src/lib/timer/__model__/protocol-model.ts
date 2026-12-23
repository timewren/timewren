/**
 * MODELBASEREDE TESTS af timer-protokollen mod en RIGTIG Postgres: generatoren
 * og kørslen, som `timer-protocol*.dbtest.ts` deler.
 *
 * fast-check genererer tilfældige sekvenser af klient-handlinger (start,
 * heartbeat, kundeskift, pause/genoptag, stop → gem → bekræft, annullér,
 * genindlæsning, "Fortsæt", gensendte/forsinkede skrivninger, extensionens
 * offline-kø, cron-oprydning og tidsspring) for flere samtidige klienter
 * (web-faner, extension, mobil) med tabte svar og ur-skævhed — og tjekker
 * invarianterne i `sim.ts` efter hver handling. Fejler en invariant, krymper
 * fast-check sekvensen til det mindste modeksempel og skriver seed + path.
 *
 * Kører KUN med TT_DB_TESTS=1 og DATABASE_URL til en kasseret database med
 * repoets schema. Se docs/testing/timer-model-tests.md.
 *
 *   TT_MODEL_RUNS=500 TT_MODEL_SEED=random — udforsk nye sekvenser
 *   TT_MODEL_SEED=123 TT_MODEL_PATH="4:2:1" — genafspil et modeksempel
 */

import { appendFileSync } from "node:fs";
import fc from "fast-check";
import type { ClientSpec, Sim } from "./sim";
import type { TargetKey } from "./world";

/**
 * sim/world importeres først når testene faktisk kører: `@/lib/db` kaster
 * uden DATABASE_URL, og så ville filen fejle i stedet for at springe over.
 */
type Harness = typeof import("./sim") & typeof import("./world");
export let h: Harness;
export async function loadHarness(): Promise<void> {
  h = { ...(await import("./sim")), ...(await import("./world")) };
}

export const ENABLED = process.env.TT_DB_TESTS === "1";
const NUM_RUNS = Number(process.env.TT_MODEL_RUNS ?? 150);
/**
 * Fast seed som standard, så CI kører de samme sekvenser hver gang (en rød
 * PR skyldes ændringen, ikke tilfældet). TT_MODEL_SEED=random udforsker nyt.
 */
const SEED =
  process.env.TT_MODEL_SEED === "random"
    ? undefined
    : Number(process.env.TT_MODEL_SEED ?? 20261003);
const PATH = process.env.TT_MODEL_PATH || undefined;
const MAX_COMMANDS = Number(process.env.TT_MODEL_MAX_COMMANDS ?? 30);

/** Faste ur-forskydninger (ms-skæve, så sessionsstarter aldrig kolliderer). */
export const SKEWS = [0, 37_123, -53_457, 89_911, -12_345];

type Step = (sim: Sim) => Promise<void>;

class Cmd implements fc.AsyncCommand<object, Sim> {
  constructor(
    readonly label: string,
    readonly dtMs: number,
    readonly step: Step,
  ) {}
  check(): boolean {
    return true;
  }
  async run(_m: object, sim: Sim): Promise<void> {
    sim.advance(this.dtMs);
    await this.step(sim);
    await sim.checkInvariants(this.toString());
  }
  toString(): string {
    return `${this.label}+${Math.round(this.dtMs / 1000)}s`;
  }
}

function clientCommands(clients: ClientSpec[]) {
  const ci = fc.integer({ min: 0, max: clients.length - 1 });
  const lost = fc.oneof(
    { weight: 4, arbitrary: fc.constant(false) },
    { weight: 1, arbitrary: fc.constant(true) },
  );
  const target = fc.constantFrom<TargetKey>("A", "B");
  const name = (i: number) => clients[i].id;
  const flag = (b: boolean, s: string) => (b ? `,${s}` : "");

  type Action = { client: number; label: string; step: Step };
  const actions: fc.Arbitrary<Action>[] = [
    fc.tuple(ci, target, fc.boolean(), lost).map(([i, t, q, l]) => ({
      client: i,
      label: `start(${name(i)},${t}${flag(q, "kø")}${flag(l, "tabt")})`,
      step: (s: Sim) => s.start(i, t, q, l),
    })),
    fc.tuple(ci, lost).map(([i, l]) => ({
      client: i,
      label: `heartbeat(${name(i)}${flag(l, "tabt")})`,
      step: (s: Sim) => s.heartbeat(i, l),
    })),
    fc.tuple(ci, target, lost).map(([i, t, l]) => ({
      client: i,
      label: `skift(${name(i)},${t}${flag(l, "tabt")})`,
      step: (s: Sim) => s.switchTarget(i, t, l),
    })),
    fc.tuple(ci, lost).map(([i, l]) => ({
      client: i,
      label: `pause(${name(i)}${flag(l, "tabt")})`,
      step: (s: Sim) => s.pause(i, l),
    })),
    fc.tuple(ci, lost).map(([i, l]) => ({
      client: i,
      label: `genoptag(${name(i)}${flag(l, "tabt")})`,
      step: (s: Sim) => s.resume(i, l),
    })),
    fc
      .tuple(ci, lost, lost, lost, fc.boolean(), lost)
      .map(([i, a, b, c, now, closed]) => ({
        client: i,
        label: `stop(${name(i)}${flag(now, "gem")}${flag(closed, "popup-lukket")}${flag(a, "claim-tabt")}${flag(b, "gem-tabt")}${flag(c, "confirm-tabt")})`,
        step: (s: Sim) => s.stop(i, a, b, c, now, closed),
      })),
    fc.tuple(ci, lost, lost).map(([i, a, b]) => ({
      client: i,
      label: `gem(${name(i)}${flag(a, "gem-tabt")}${flag(b, "confirm-tabt")})`,
      step: (s: Sim) => s.save(i, a, b),
    })),
    fc.tuple(ci, lost).map(([i, l]) => ({
      client: i,
      label: `annullér(${name(i)}${flag(l, "tabt")})`,
      step: (s: Sim) => s.cancelSave(i, l),
    })),
    ci.map((i) => ({
      client: i,
      label: `genindlæs(${name(i)})`,
      step: (s: Sim) => s.reload(i),
    })),
    ci.map((i) => ({
      client: i,
      label: `afstem(${name(i)})`,
      step: (s: Sim) => s.reconcileCmd(i),
    })),
    ci.map((i) => ({
      client: i,
      label: `kø-gensend(${name(i)})`,
      step: (s: Sim) => s.replay(i),
    })),
    ci.map((i) => ({
      client: i,
      label: `tøm-kø(${name(i)})`,
      step: (s: Sim) => s.flushQueue(i),
    })),
    fc.tuple(ci, lost).map(([i, l]) => ({
      client: i,
      label: `fortsæt(${name(i)}${flag(l, "tabt")})`,
      step: (s: Sim) => s.continueEntry(i, l),
    })),
    fc.tuple(ci, lost).map(([i, l]) => ({
      client: i,
      label: `hurtig-stop(${name(i)}${flag(l, "tabt")})`,
      step: (s: Sim) => s.quickStop(i, l),
    })),
  ];
  // start, heartbeat, skift, pause, genoptag, stop, gem, annullér,
  // genindlæs, afstem, gensend, tøm-kø, fortsæt, hurtig-stop
  const weights = [4, 2, 2, 1, 1, 4, 3, 1, 1, 1, 2, 1, 3, 1];
  return fc.oneof(
    ...actions.map((arbitrary, i) => ({ weight: weights[i], arbitrary })),
  );
}

function commandsFor(clients: ClientSpec[]) {
  const action = clientCommands(clients);
  const dt = fc.integer({ min: 1_000, max: 90_000 });
  const single = fc
    .tuple(action, dt)
    .map(([a, d]) => new Cmd(a.label, d, a.step));
  // To klienter på én gang — rigtig samtidighed mod databasen
  const parallel = fc.tuple(action, action, dt).map(
    ([a, b, d]) =>
      new Cmd(`samtidig[${a.label} ‖ ${b.label}]`, d, async (s) => {
        if (a.client === b.client) {
          // Samme klient gør ikke to ting på én gang
          await a.step(s);
          await b.step(s);
        } else {
          await Promise.all([a.step(s), b.step(s)]);
        }
      }),
  );
  const tick = fc
    .integer({ min: 60_000, max: 45 * 60_000 })
    .map((ms) => new Cmd(`tid`, ms, async () => {}));
  const cron = fc
    .constant(null)
    .map(() => new Cmd("cron", 1_000, (s) => s.cleanup()));
  return fc.commands(
    [...Array<typeof single>(8).fill(single), parallel, parallel, tick, cron],
    { maxCommands: MAX_COMMANDS, size: "max" },
  );
}

export async function runCron(): Promise<void> {
  const { GET } = await import("@/app/api/cron/timer-cleanup/route");
  const res = await GET(
    new Request("http://model.test/api/cron/timer-cleanup", {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }),
  );
  if (res.status !== 200) {
    throw new Error(`timer-cleanup svarede ${res.status}: ${await res.text()}`);
  }
}

let runNo = 0;

/** Hver kørsel får sin egen dag, så klippekort/poster ikke deler dato. */
export function nextRunStart(): number {
  runNo++;
  return Date.UTC(2026, 9, 5, 7, 0, 0) + runNo * 86_400_000;
}

async function runScenario(
  specs: ClientSpec[],
  cmds: Iterable<fc.AsyncCommand<object, Sim>>,
): Promise<void> {
  const start = nextRunStart();
  const fx = await h.seedFixture(start);
  const clock = new h.SimClock(start);
  const sim = new h.Sim(fx, clock, specs, runCron);
  try {
    await fc.asyncModelRun(() => ({ model: {}, real: sim }), cmds);
    await sim.finish();
    if (process.env.TT_MODEL_DEBUG) {
      appendFileSync(
        process.env.TT_MODEL_DEBUG,
        `--- kørsel ${runNo} (${sim.trace.length} kald) ---\n${sim.trace.join("\n")}\n`,
      );
    }
  } catch (err) {
    if (err instanceof h.Violation) {
      err.message += `\n--- spor (sidste 40 kald) ---\n${sim.trace.slice(-40).join("\n")}`;
    }
    throw err;
  }
}

export function property(specs: ClientSpec[]) {
  return fc.asyncProperty(commandsFor(specs), (cmds) =>
    runScenario(specs, cmds),
  );
}

export const assertOpts = {
  numRuns: NUM_RUNS,
  seed: SEED,
  path: PATH,
  endOnFailure: false,
  verbose: 1 as const,
};
