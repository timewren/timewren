import { inspect } from "node:util";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { redactError, redactText, redactValue } from "./redact-error";

const EMAIL = "person@example.test";
const SQL = 'select "id" from "users" where "email" = $1';

function queryError() {
  const cause = Object.assign(new Error("connection reset"), {
    code: "ECONNRESET",
  });
  return new DrizzleQueryError(SQL, [EMAIL, "private note"], cause);
}

describe("redactText", () => {
  it("cuts the bound values and keeps the SQL text", () => {
    const text = redactText(queryError().message);
    expect(text).toContain(SQL);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain("private note");
  });

  it("masks e-mail addresses anywhere in the text", () => {
    expect(redactText(`Mail to ${EMAIL} failed`)).toBe(
      "Mail to [email] failed",
    );
  });

  it("masks e-mail addresses with letters outside a-z in the domain", () => {
    expect(redactText("Mail to person@blåbær.example failed")).toBe(
      "Mail to [email] failed",
    );
  });

  it("masks the value Postgres repeats in a syntax error", () => {
    expect(redactText('invalid input syntax for type uuid: "Jane Doe"')).toBe(
      'invalid input syntax for type uuid: "[value]"',
    );
  });

  it("leaves ordinary text alone", () => {
    expect(redactText("Missing params: id")).toBe("Missing params: id");
  });
});

describe("redactError", () => {
  it("cleans message and stack, and keeps the database error code", () => {
    const clean = redactError(queryError()) as Error & { cause: unknown };
    expect(clean).toBeInstanceOf(Error);
    expect(clean.message).toContain(SQL);
    expect(`${clean.message}${clean.stack}`).not.toMatch(
      /person@example|private note/,
    );
    expect(clean.stack).toContain("redact-error.test");
    expect(clean.cause).toMatchObject({ code: "ECONNRESET" });
    expect(clean).not.toHaveProperty("params");
  });

  it.each([
    ["detail", `Key (email)=(${EMAIL}) already exists.`],
    ["where", "unnamed portal parameter $1 = 'private note'"],
    ["parameters", ["private note"]],
  ])("drops the driver field %s, alone and as cause", (field, value) => {
    const make = () =>
      Object.assign(new Error("duplicate key value"), {
        code: "23505",
        [field]: value,
      });
    const wrapped = new DrizzleQueryError(SQL, [EMAIL], make());
    for (const error of [
      make(),
      wrapped,
      new Error("Job", { cause: make() }),
    ]) {
      const printed = inspect(redactError(error), { depth: 10 });
      expect(printed).not.toMatch(/person@example|private note/);
      expect(printed).toContain("duplicate key value");
      expect(printed).toContain("23505");
    }
  });

  it("cleans a query error nested as cause", () => {
    const clean = redactError(
      new Error("Job failed", { cause: queryError() }),
    ) as Error & { cause: Error };
    expect(clean.message).toBe("Job failed");
    expect(clean.cause.message).toContain(SQL);
    expect(clean.cause.message).not.toContain(EMAIL);
  });

  it("returns the same instance when there is nothing to clean", () => {
    const error = new Error("plain");
    expect(redactError(error)).toBe(error);
  });

  it("survives a circular cause", () => {
    const error = new Error(`x ${EMAIL}`) as Error & { cause?: unknown };
    error.cause = error;
    expect((redactError(error) as Error).message).toBe("x [email]");
  });
});

describe("redactValue", () => {
  it("cleans strings in nested run metadata", () => {
    expect(
      redactValue({ errors: [`a: ${queryError().message}`], count: 2 }),
    ).toEqual({ errors: [`a: Failed query: ${SQL}`], count: 2 });
  });
});
