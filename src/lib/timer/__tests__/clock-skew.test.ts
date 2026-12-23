import { describe, expect, it } from "vitest";
import {
  clampNewSessionStart,
  clockOffsetMs,
  futureStartSkewMs,
  isFutureStart,
} from "../clock-skew";

const NOW = new Date("2026-12-21T09:00:00.000Z");

describe("ur-forskel", () => {
  it("almindelig ur-forskel og netværksforsinkelse (op til 2 min) røres ikke", () => {
    const start = new Date(NOW.getTime() + 120_000);
    expect(isFutureStart(start, NOW)).toBe(false);
    expect(clampNewSessionStart(start, NOW)).toBe(start);
    expect(futureStartSkewMs(start, NOW)).toBe(0);
  });

  it("ét millisekund over 2 min er for langt fremme", () => {
    const start = new Date(NOW.getTime() + 120_001);
    expect(isFutureStart(start, NOW)).toBe(true);
    expect(futureStartSkewMs(start, NOW)).toBe(120_001);
  });

  it("en start 10 min ude i fremtiden bliver serverens nu", () => {
    const start = new Date(NOW.getTime() + 10 * 60_000);
    expect(isFutureStart(start, NOW)).toBe(true);
    expect(clampNewSessionStart(start, NOW)?.toISOString()).toBe(
      NOW.toISOString(),
    );
    expect(futureStartSkewMs(start.getTime(), NOW)).toBe(10 * 60_000);
  });

  it("en start i fortiden (startede tidligere) røres aldrig", () => {
    const start = new Date(NOW.getTime() - 3 * 3_600_000);
    expect(clampNewSessionStart(start, NOW)).toBe(start);
    expect(clampNewSessionStart(null, NOW)).toBeNull();
  });

  it("klientens ur-forskel regnes ud fra serverTime og rundturen", () => {
    // Klienten går 5 min bagud; rundturen tog 400 ms
    const sent = NOW.getTime() - 5 * 60_000;
    const received = sent + 400;
    const serverTime = new Date(NOW.getTime() + 200).toISOString();
    expect(clockOffsetMs(serverTime, sent, received)).toBe(5 * 60_000);
    expect(clockOffsetMs("ikke en dato", sent, received)).toBe(0);
  });
});
