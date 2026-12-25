import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerLocaleResolver } from "@/i18n/sync-text";
import { isProviderNotFound } from "@/lib/invoices/provider-export-state";
import { BaseIntegration, isRateLimited } from "../base";
import { BillyIntegration } from "../billy";
import { DineroIntegration } from "../dinero";
import { EconomicIntegration } from "../economic";

/** Answers every call with the error and returns what the user would see. */
async function shown(
  provider: "billy" | "dinero" | "economic",
  body: unknown,
  status = 400,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
        }),
    ),
  );
  const call =
    provider === "billy"
      ? new BillyIntegration("billy-secret-key").getOrganization()
      : provider === "dinero"
        ? new DineroIntegration("dinero-secret-key", "org").getContact("c")
        : new EconomicIntegration("app-secret-key", "grant-key").getCustomer(1);
  return (await call.catch((e) => e)) as Error & { statusCode?: number };
}

const economicError = (errors: unknown) => ({
  message: "Validation failed. 1 error found.",
  errorCode: "E04300",
  developerHint: "Inspect validation errors and correct your request.",
  httpStatusCode: 400,
  errors,
});

let locale = "da";
beforeEach(() => {
  locale = "da";
  registerLocaleResolver(() => locale);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(
    BaseIntegration.prototype as unknown as { delay: () => Promise<void> },
    "delay",
  ).mockResolvedValue();
});
afterEach(() => {
  registerLocaleResolver(() => undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("errors with their own text", () => {
  const YEAR = economicError({
    date: {
      errors: [
        {
          propertyName: "date",
          errorMessage: "Accounting Year not found",
          errorCode: "E04041",
          inputValue: "2027-01-01",
        },
      ],
    },
  });

  it.each([
    ["economic", YEAR, 400, "intet åbent regnskabsår", "no open accounting"],
    [
      "dinero",
      { code: 101, message: "Invalid vat number" },
      400,
      "CVR- eller momsnummer",
      "CVR or VAT number",
    ],
    [
      "dinero",
      { message: "Validation", validationErrors: { x: "Invalid vat number" } },
      400,
      "CVR- eller momsnummer",
      "CVR or VAT number",
    ],
    [
      "dinero",
      { code: 40, message: "Not found" },
      404,
      "Dinero kan ikke finde det",
      "Dinero cannot find what",
    ],
    [
      "dinero",
      { code: 63, message: "Invalid InvoiceGuid, no results found." },
      400,
      "Dinero kan ikke finde fakturaen eller kreditnotaen",
      "Dinero cannot find the invoice or credit note",
    ],
    ["dinero", "Too Many Requests", 429, "Vent et par minutter", "Wait a few"],
    ["billy", {}, 429, "Vent et par minutter", "Wait a few"],
  ] as const)("%s %j", async (provider, body, status, da, en) => {
    const error = await shown(provider, body, status);
    expect(error.message).toContain(da);
    expect(error.statusCode).toBe(status);
    expect(isRateLimited(error)).toBe(status === 429);
    // Code 63 is not "does not exist", which could release a link.
    expect(isProviderNotFound(error)).toBe(status === 404);
    locale = "en";
    expect((await shown(provider, body, status)).message).toContain(en);
  });
});

describe("other errors", () => {
  it.each([
    [
      "e-conomic, on a line",
      "economic",
      economicError({
        lines: [
          {
            arrayIndex: 0,
            unit: {
              errors: [
                {
                  errorCode: "E06000",
                  message: "unit does not exist.",
                  value: 10,
                  developerHint: "Find a list of units at https://x.test",
                },
              ],
            },
          },
        ],
      }),
      "unit does not exist.",
    ],
    [
      "Dinero, per field",
      "dinero",
      {
        code: 42,
        message: "The request had validation errors",
        validationErrors: { Date: "Date is required", Name: "Name is empty" },
      },
      "Date is required; Name is empty",
    ],
    [
      "ASP.NET's ModelState",
      "dinero",
      { Message: "The request is invalid.", ModelState: { a: ["Bad", "Bad"] } },
      "Bad",
    ],
    [
      "Billy, only an outer text",
      "billy",
      { meta: { success: false }, errorMessage: "No access to the product" },
      "No access to the product",
    ],
    [
      "a list of errors",
      "billy",
      { errors: [{ message: "First" }, { error: "Second" }] },
      "First; Second",
    ],
  ] as const)(
    "shows the innermost text: %s",
    async (_n, provider, body, text) => {
      expect((await shown(provider, body)).message).toBe(text);
    },
  );

  it("never shows an answer it does not know", async () => {
    for (const body of [
      { customer: { name: "Karen Kunde" }, token: "abc" },
      "<html>Karen Kunde</html>",
      { errors: { name: { inputValue: "Karen Kunde", code: 7 } } },
      { message: { name: "Karen Kunde" } },
    ]) {
      const { message } = await shown("dinero", body);
      expect(message).not.toMatch(/Karen|abc|\{/);
      expect(message).toContain("Dinero");
      expect(message).toContain("400");
    }
  });

  it("never shows our tokens, and cuts a long text", async () => {
    const { message } = await shown("dinero", {
      message: `Bad token dinero-secret-key ${"x".repeat(1000)}`,
    });
    expect(message).not.toContain("dinero-secret-key");
    expect(message.length).toBeLessThanOrEqual(300);
    expect(
      (await shown("economic", { message: "grant-key is unknown" })).message,
    ).not.toContain("grant-key");
  });
});

it("asks Dinero for the fields it leaves out by itself", async () => {
  const urls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(new URL(url));
      return Response.json(url.includes("products") ? { Collection: [] } : []);
    }),
  );
  const dinero = new DineroIntegration("key", "org");
  await dinero.getAccounts();
  await dinero.getSalesAccountsWithVat();
  await dinero.getProducts();
  const fields = (part: string) =>
    urls
      .filter((u) => u.pathname.endsWith(part))
      .map((u) => u.searchParams.get("fields"));
  const accounts = "AccountNumber,Name,VatCode,Category,IsHidden";
  expect(fields("/accounts/entry")).toEqual([accounts, accounts]);
  expect(fields("/products")[0]?.split(",")).toEqual(
    expect.arrayContaining(["ProductGuid", "Name", "ProductNumber"]),
  );
});
