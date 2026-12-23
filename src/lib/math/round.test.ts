import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { round2 } from "./round";

describe("round2", () => {
  it.each([
    [0.1 + 0.2, 0.3],
    [1.005, 1],
    [2.675, 2.68],
    [-1.234, -1.23],
    // An exact half rounds up, also below zero
    [-1.125, -1.12],
    [-1.236, -1.24],
    // Plain float rounding, unlike lib/einvoice/model.ts (146.9)
    [0.21 * 699.5, 146.89],
  ])("rounds %d to %d", (input, expected) => {
    expect(round2(input)).toBe(expected);
  });

  it("gives the same result as the expression it replaced", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true }), (n) => {
        expect(round2(n)).toBe(Math.round(n * 100) / 100);
      }),
    );
  });
});
