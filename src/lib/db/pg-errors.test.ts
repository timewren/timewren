import { describe, expect, it } from "vitest";
import { isTemporaryDatabaseError, isUniqueViolation } from "./pg-errors";

describe("isUniqueViolation", () => {
  it("genkender postgres-js-fejl med code direkte", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
  });

  it("genkender Drizzle-indpakket fejl via cause", () => {
    const err = new Error("Failed query");
    (err as Error & { cause?: unknown }).cause = { code: "23505" };
    expect(isUniqueViolation(err)).toBe(true);
  });

  it("er robust over for alt andet", () => {
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
    expect(isUniqueViolation("23505")).toBe(false);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
  });
});

describe("isTemporaryDatabaseError", () => {
  const wrapped = (code: string) =>
    new Error("Failed query", { cause: Object.assign(new Error(), { code }) });

  it.each([
    "CONNECTION_CLOSED",
    "CONNECT_TIMEOUT",
    "ECONNREFUSED",
    "ECONNRESET",
    "08006",
    "40001",
    "40P01",
    "53300",
    "55P03",
    "57014",
    "57P01",
    "25006",
  ])("%s kan lykkes senere", (code) => {
    expect(isTemporaryDatabaseError({ code })).toBe(true);
    expect(isTemporaryDatabaseError(wrapped(code))).toBe(true);
  });

  it.each(["22P02", "23503", "23505", "25P02", "42703", "42P01", "ERR_X"])(
    "%s bliver ikke bedre af et nyt forsøg",
    (code) => {
      expect(isTemporaryDatabaseError({ code })).toBe(false);
      expect(isTemporaryDatabaseError(wrapped(code))).toBe(false);
    },
  );

  it("en ukendt fejl er varig", () => {
    for (const err of [null, "57P01", new Error("x"), new TypeError("x")]) {
      expect(isTemporaryDatabaseError(err)).toBe(false);
    }
  });
});
