import { expect, it } from "vitest";
import { formatDecimalHours } from "../format";

it.each([
  [0, "0", "0"],
  [0.25, "0,25", "0.25"],
  [7.5, "7,5", "7.5"],
  [1234.5, "1.234,5", "1,234.5"],
  [-2.25, "-2,25", "-2.25"],
  ["7.50", "7,5", "7.5"],
  [null, "0", "0"],
  ["ukendt", "0", "0"],
])("writes %s hours with the language's decimal sign", (hours, da, en) => {
  expect(formatDecimalHours(hours, { locale: "da" })).toBe(da);
  expect(formatDecimalHours(hours, { locale: "en" })).toBe(en);
});

it("rounds without leaving a negative zero", () => {
  expect(formatDecimalHours(6.04, { decimals: 1, locale: "da" })).toBe("6");
  expect(formatDecimalHours(-0.001, { locale: "da" })).toBe("0");
});
