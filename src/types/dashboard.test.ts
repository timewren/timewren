import { describe, expect, it } from "vitest";
import { widgetAllowed } from "./dashboard";

const on = () => true;
const off = () => false;

describe("widgetAllowed", () => {
  it("skjuler cashflow og moms for roller uden læseadgang til fakturaer", () => {
    for (const id of ["cashflow", "vat-overview"]) {
      expect(widgetAllowed(id, on, false)).toBe(false);
      expect(widgetAllowed(id, on, true)).toBe(true);
      expect(widgetAllowed(id, off, true)).toBe(false);
    }
  });

  it("lader andre widgets følge modulet alene", () => {
    expect(widgetAllowed("tasks-upcoming", on, false)).toBe(true);
    expect(widgetAllowed("tasks-upcoming", off, true)).toBe(false);
    expect(widgetAllowed("stats-hours", off, false)).toBe(true);
  });
});
