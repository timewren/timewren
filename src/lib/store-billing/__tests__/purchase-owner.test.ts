import { describe, expect, it } from "vitest";
import { comparePeriods } from "../state";

describe("comparePeriods", () => {
  const base = Date.parse("2026-07-01T12:00:00.900Z");
  it.each([
    [0, 0],
    [99, 0],
    [200, 0],
    [999, 0],
    [1000, 1],
    [60_000, 1],
  ])("%i ms fra hinanden giver %i, også over et sekundskift", (ms, sign) => {
    const [a, b] = [new Date(base), new Date(base + ms)];
    expect(Math.sign(comparePeriods(b, a))).toBe(sign);
    expect(Math.sign(comparePeriods(a, b)) + sign).toBe(0);
  });
});
