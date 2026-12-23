import { describe, expect, it } from "vitest";
import { sameNetAmount } from "./uncertain-export";

describe("sameNetAmount", () => {
  // 0,5 × 333,33 = 166,665: afrundet pr. linje 666,68, ellers 666,66
  const lines = Array.from({ length: 4 }, () => ({
    quantity: 0.5,
    price: 333.33,
  }));

  it("genkender en kladde, der er afrundet pr. linje", () => {
    expect(sameNetAmount(lines, 666.68)).toBe(true);
  });

  it("genkender en kladde, der kun er afrundet på totalen", () => {
    expect(sameNetAmount(lines, 666.66)).toBe(true);
  });

  it("afviser et andet beløb og et manglende beløb", () => {
    expect(sameNetAmount(lines, 666.7)).toBe(false);
    expect(sameNetAmount(lines, undefined)).toBe(false);
  });
});
