import { describe, expect, it } from "vitest";
import { liveBalance } from "../balance";

describe("liveBalance", () => {
  it("trækker timerens tid fra saldoen, mens den kører", () => {
    expect(liveBalance(2, 10, 30 * 60)).toEqual({
      remainingHours: 1.5,
      level: "ok",
    });
  });

  it("advarer, når der er 15 min eller 10 % af kortet tilbage", () => {
    // 10 t-kort: 10 % = 1 t
    expect(liveBalance(1.5, 10, 31 * 60).level).toBe("low");
    // 2 t-kort: 10 % = 12 min, så 15 min gælder
    expect(liveBalance(0.4, 2, 10 * 60).level).toBe("low");
    expect(liveBalance(0.4, 2, 5 * 60).level).toBe("ok");
  });

  it("er over, når timeren har brugt mere end saldoen", () => {
    expect(liveBalance(0.4, 10, 30 * 60)).toEqual({
      remainingHours: -0.1,
      level: "over",
    });
  });
});
