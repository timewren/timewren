import { describe, expect, it } from "vitest";
import { convertConsumptionToHours, parseDanishNumber } from "./csv-parser";

describe("parseDanishNumber", () => {
  it.each([
    ["7,5", 7.5],
    ["7.5", 7.5],
    ["1.234,5", 1234.5],
    ["1,234.5", 1234.5],
    ["22.500", 22500],
    ["1.234.567", 1234567],
    ["8.000,00 kr.", 8000],
    ["kr. 8.000,-", 8000],
    ["1 234,5", 1234.5],
    ["1\u00a0234,5", 1234.5],
    ["0.125", 0.125],
    [",5", 0.5],
    ["-2,5", -2.5],
    ["10", 10],
    ["10 klip", 10],
  ])("reads %s as %s", (text, expected) => {
    expect(parseDanishNumber(text)).toBe(expected);
  });

  it.each(["", "---", "ingen", "1.2.3", undefined])("reads %s as 0", (text) => {
    expect(parseDanishNumber(text)).toBe(0);
  });
});

describe("convertConsumptionToHours", () => {
  it.each([
    ["01:30", "timer", 1.5],
    ["01:30:00", "minutter", 1.5],
    ["7,5", "timer", 7.5],
    ["7.5", "Timer", 7.5],
    ["90", "minutter", 1.5],
    // Without a known unit the number can be anything
    ["90", "", 0],
    ["90", "stk", 0],
    ["---", "timer", 0],
  ])("reads %s %s as %s hours", (text, unit, expected) => {
    expect(convertConsumptionToHours(text, unit)).toBe(expected);
  });
});
