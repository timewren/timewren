import { describe, expect, it } from "vitest";
import { globalErrorLocale } from "./i18n-global-error-locale";

const TEXTS = ["da", "en", "de", "es"] as const;

describe("globalErrorLocale", () => {
  it.each([
    ["locale=fr", "timetrack", "en"],
    ["locale=fr", "timewren", "en"],
    ["a=1; locale=da", "timewren", "da"],
    ["locale=de", "timetrack", "de"],
    ["", "timetrack", "da"],
    ["", "timewren", "en"],
  ] as const)("cookie '%s' på %s giver %s", (cookie, brand, expected) => {
    expect(globalErrorLocale(cookie, brand, TEXTS)).toBe(expected);
  });
});
