import { describe, expect, it } from "vitest";
import {
  canSaveLongSession,
  durationUntil,
  isLongSession,
} from "../long-session";

const H = 3600;
const at = (hour: number) => new Date(Date.UTC(2026, 11, 21, hour));

describe("long session", () => {
  it("asks above 12 hours and refuses a full day", () => {
    expect(isLongSession(12 * H)).toBe(false);
    expect(isLongSession(12 * H + 1)).toBe(true);
    expect(canSaveLongSession(24 * H - 1)).toBe(true);
    expect(canSaveLongSession(24 * H)).toBe(false);
    expect(canSaveLongSession(0)).toBe(false);
  });

  it("keeps an earlier break subtracted", () => {
    // 08 to 22 with an hour's break; the user really stopped at 16
    const session = {
      durationSeconds: 13 * H,
      startTime: at(8),
      endTime: at(22),
    };
    expect(durationUntil(session, at(16))).toBe(7 * H);
    expect(durationUntil(session, at(22))).toBe(13 * H);
  });

  it("uses the time span once the timer has hit its 24 hour ceiling", () => {
    const session = {
      durationSeconds: 24 * H,
      startTime: at(8),
      endTime: at(50),
    };
    expect(durationUntil(session, at(16))).toBe(8 * H);
  });

  it("gives nothing for an end outside the session", () => {
    const session = {
      durationSeconds: 13 * H,
      startTime: at(8),
      endTime: at(21),
    };
    expect(durationUntil(session, at(8))).toBe(0);
    expect(durationUntil(session, at(22))).toBe(0);
    expect(durationUntil(session, new Date(Number.NaN))).toBe(0);
  });
});
