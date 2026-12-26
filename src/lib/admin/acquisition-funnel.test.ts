import { describe, expect, it } from "vitest";
import {
  assembleAcquisitionFunnel,
  type FunnelRow,
  funnelCutoff,
  funnelMonths,
} from "./acquisition-funnel";
import {
  MAX_SOURCES,
  OTHER_SOURCE,
  stepRate,
} from "./acquisition-funnel-shared";

const row = (month: string, source: string, signups: number): FunnelRow => ({
  month,
  source,
  signups,
  activated: 1,
  paying: 1,
  payingNotActivated: 0,
});

describe("funnelCutoff", () => {
  it("is Danish midnight seven days back, so every window has closed", () => {
    // 00:30 on 23 December in Copenhagen
    expect(funnelCutoff(new Date("2026-12-22T23:30:00Z")).toISOString()).toBe(
      "2026-12-15T23:00:00.000Z",
    );
  });
});

describe("funnelMonths", () => {
  const months = (now: string) =>
    funnelMonths(3, funnelCutoff(new Date(now))).map((m) => [
      m.label,
      m.end.toISOString(),
    ]);

  it("ends the newest month at the cutoff, not at the end of the month", () => {
    expect(months("2026-12-22T12:00:00Z")).toEqual([
      ["2026-10", "2026-10-31T23:00:00.000Z"],
      ["2026-11", "2026-11-30T23:00:00.000Z"],
      ["2026-12", "2026-12-14T23:00:00.000Z"],
    ]);
  });

  it("still has the asked number of months before the new one has closed", () => {
    expect(months("2026-12-03T12:00:00Z")).toEqual([
      ["2026-09", "2026-09-30T22:00:00.000Z"],
      ["2026-10", "2026-10-31T23:00:00.000Z"],
      ["2026-11", "2026-11-25T23:00:00.000Z"],
    ]);
    // The cutoff is exactly the first of December
    expect(months("2026-12-08T12:00:00Z").at(-1)).toEqual([
      "2026-11",
      "2026-11-30T23:00:00.000Z",
    ]);
  });
});

describe("assembleAcquisitionFunnel", () => {
  it("sums by month (newest first, empty months kept) and by source", () => {
    const funnel = assembleAcquisitionFunnel(
      ["2026-10", "2026-11", "2026-12"],
      [
        row("2026-10", "google", 3),
        row("2026-12", "google", 2),
        row("2026-12", "direct", 9),
      ],
    );
    expect(funnel.totals).toEqual({
      signups: 14,
      activated: 3,
      paying: 3,
      payingNotActivated: 0,
    });
    expect(funnel.cohorts.map((c) => [c.month, c.signups])).toEqual([
      ["2026-12", 11],
      ["2026-11", 0],
      ["2026-10", 3],
    ]);
    expect(funnel.sources.map((s) => [s.source, s.signups])).toEqual([
      ["direct", 9],
      ["google", 5],
    ]);
  });

  it("folds the smallest sources into one row without losing sign-ups", () => {
    const rows = Array.from({ length: MAX_SOURCES + 3 }, (_, i) =>
      row("2026-12", `source-${i}`, 100 - i),
    );
    const { sources, totals } = assembleAcquisitionFunnel(["2026-12"], rows);
    expect(sources).toHaveLength(MAX_SOURCES + 1);
    expect(sources.at(-1)).toMatchObject({
      source: OTHER_SOURCE,
      activated: 3,
    });
    expect(sources.reduce((n, s) => n + s.signups, 0)).toBe(totals.signups);
  });
});

describe("stepRate", () => {
  it("has no rate after an empty or unmeasured step", () => {
    expect(stepRate(1, 4)).toBe(25);
    expect(stepRate(1, 0)).toBeNull();
    expect(stepRate(1, null)).toBeNull();
  });
});
