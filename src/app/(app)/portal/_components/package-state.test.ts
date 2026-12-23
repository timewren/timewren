import { describe, expect, it } from "vitest";
import { isActivePortalPackage } from "./package-state";

describe("isActivePortalPackage", () => {
  it("kun is_active = true giver et aktivt kort med forny-knap", () => {
    expect(isActivePortalPackage({ isActive: true })).toBe(true);
    expect(isActivePortalPackage({ isActive: false })).toBe(false);
  });

  // requestRenewal kræver is_active = true i SQL: et NULL-kort vist som
  // aktivt gav en knap, serveren altid afviste (TIMETRACK-27).
  it("NULL er ikke aktivt", () => {
    expect(isActivePortalPackage({ isActive: null })).toBe(false);
  });
});
