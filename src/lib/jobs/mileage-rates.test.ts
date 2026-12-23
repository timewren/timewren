import { describe, expect, it } from "vitest";
import { STATE_MILEAGE_RATES, stateMileageRate } from "./mileage-rates";

describe("statens takst for kørselsgodtgørelse", () => {
  it("bruger turens år", () => {
    expect(stateMileageRate("2026-12-31")).toBe(STATE_MILEAGE_RATES[2026]);
    expect(stateMileageRate("2027-01-01")).toBe(STATE_MILEAGE_RATES[2027]);
  });

  it("et år uden kendt sats bruger det seneste kendte år før", () => {
    expect(stateMileageRate("2031-06-01")).toBe(STATE_MILEAGE_RATES[2027]);
  });

  it("ture før den første kendte sats bruger den første", () => {
    expect(stateMileageRate("2024-06-01")).toBe(STATE_MILEAGE_RATES[2026]);
  });
});
