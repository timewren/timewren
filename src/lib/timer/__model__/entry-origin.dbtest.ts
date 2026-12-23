/**
 * Oprindelsen af en tidspost vurderes på rækken, som den gemmes (review 2,
 * hours_mismatch): en opdatering kan ændre både source og start, og
 * stabilitetsvagten ser den nye række. `isTimerOriginEntry` skal derfor bruge
 * den nye source og start frem for den gemte, også i SQL-opslaget mod
 * timer_events.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */

import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

const ENABLED = process.env.TT_DB_TESTS === "1";

type Deps = {
  db: typeof import("@/lib/db").db;
  schema: typeof import("@/lib/db/schema");
  origin: typeof import("@/lib/timer/entry-origin");
  world: typeof import("./world");
};
let d: Deps;

const HOUR = 3_600_000;

describe.skipIf(!ENABLED)("isTimerOriginEntry på den nye række", () => {
  beforeAll(async () => {
    d = {
      db: (await import("@/lib/db")).db,
      schema: await import("@/lib/db/schema"),
      origin: await import("@/lib/timer/entry-origin"),
      world: await import("./world"),
    };
  });

  async function seed(source: string) {
    const fx = await d.world.seedFixture();
    const storedStart = new Date(Date.now() - 3 * HOUR);
    const timerStart = new Date(Date.now() - 2 * HOUR);
    const [entry] = await d.db
      .insert(d.schema.timeEntries)
      .values({
        userId: fx.userId,
        organizationId: fx.orgId,
        projectId: fx.targets.A.projectId,
        description: "Oprindelse",
        hours: "3.00",
        date: storedStart,
        startTime: storedStart,
        endTime: new Date(),
        source,
      } as never)
      .returning({ id: d.schema.timeEntries.id });
    // En timer-session, der startede på et andet tidspunkt end den gemte start
    await d.db.insert(d.schema.timerEvents).values({
      userId: fx.userId,
      event: "start",
      source: "web",
      startTime: timerStart,
    } as never);
    return { id: entry.id, storedStart, timerStart };
  }

  it("matcher timerhændelser mod den nye start, ikke den gemte", async () => {
    const { id, storedStart, timerStart } = await seed("manual");
    const is = (startTime?: Date) =>
      d.origin.isTimerOriginEntry(d.db, { id, source: "manual", startTime });

    expect(await is()).toBe(false);
    expect(await is(storedStart)).toBe(false);
    expect(await is(timerStart)).toBe(true);
  });

  it("bruger den nye source: en timer-post gjort manuel er ikke længere timer", async () => {
    const { id, storedStart } = await seed("timer");

    expect(await d.origin.isTimerOriginEntry(d.db, { id })).toBe(true);
    expect(
      await d.origin.isTimerOriginEntry(d.db, {
        id,
        source: "manual",
        startTime: storedStart,
      }),
    ).toBe(false);
  });
});
