import { describe, expect, it } from "vitest";
import { timerGuardFields } from "./timer-guards";

describe("timerGuardFields (POST /api/v1/timer)", () => {
  it("sender kun de vagtfelter, kalderen har sat", () => {
    expect(timerGuardFields({ isRunning: true })).toEqual({});
    expect(
      timerGuardFields({
        sessionId: "4f1c2b0e-8a7d-4b0e-9a55-1d2c3b4a5f60",
        expectedVersion: 7,
        clientOpId: "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b",
        expectedStartTime: 1_766_300_000_000,
        isFreshStart: true,
        description: "ignoreres her",
      }),
    ).toEqual({
      sessionId: "4f1c2b0e-8a7d-4b0e-9a55-1d2c3b4a5f60",
      expectedVersion: 7,
      clientOpId: "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b",
      expectedStartTime: 1_766_300_000_000,
      isFreshStart: true,
    });
  });
});
