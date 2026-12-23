import { describe, expect, it } from "vitest";
import {
  inferSupplyType,
  isSameVatNumber,
  isVatCase,
  resolveVatCase,
  splitVatNumber,
  type VatCaseInput,
  vatCaseRate,
} from "./vat-case";

const german = { country: "Tyskland", cvrNumber: "DE123456789" };
const american = { country: "USA", cvrNumber: null };
const danish = { country: "Danmark", cvrNumber: "12345678" };

function resolve(input: Partial<VatCaseInput>) {
  const result = resolveVatCase({
    totals: { showVat: true, vatRate: 0 },
    vatTreatment: null,
    isCreditNote: false,
    supplyType: null,
    client: danish,
    ...input,
  });
  if (result.kind === "special") return result.vatCase;
  return result.kind === "problem" ? result.problem : result.kind;
}

describe("resolveVatCase", () => {
  it("leaves 25 % alone and names other rates", () => {
    const at = (vatRate: number) => ({ totals: { showVat: true, vatRate } });
    expect(resolve(at(25))).toBe("ordinary");
    expect(resolve(at(0))).toBe("zero_rate");
    expect(resolve(at(12.5))).toBe("rate_12.5");
  });

  it("lets a seller without VAT registration win over the treatment", () => {
    expect(
      resolve({
        totals: { showVat: false, vatRate: 0 },
        vatTreatment: "reverse_charge",
        client: german,
      }),
    ).toBe("not_registered");
  });

  it("tells the three kinds of reverse charge apart", () => {
    const rc = (extra: Partial<VatCaseInput>) =>
      resolve({ vatTreatment: "reverse_charge", ...extra });
    expect(rc({ client: danish })).toBe("domestic_reverse_charge");
    expect(rc({ client: german, supplyType: "services" })).toBe("eu_services");
    expect(rc({ client: german, supplyType: "goods" })).toBe("eu_goods");
    expect(rc({ client: american, supplyType: "services" })).toBe(
      "export_services",
    );
  });

  it("asks instead of guessing", () => {
    const rc = (client: VatCaseInput["client"], extra = {}) =>
      resolve({ vatTreatment: "reverse_charge", client, ...extra });
    const supplyType = "services" as const;
    expect(rc(german)).toBe("supplyTypeNeeded");
    expect(rc({ country: null, cvrNumber: "DE123456789" })).toBe(
      "countryMissing",
    );
    expect(rc({ country: "Tyskland", cvrNumber: null }, { supplyType })).toBe(
      "vatNumberMissing",
    );
    expect(
      rc({ country: "Tyskland", cvrNumber: "SE123456789001" }, { supplyType }),
    ).toBe("vatNumberMissing");
  });

  it("accepts Greece's own VAT prefix", () => {
    expect(
      resolve({
        vatTreatment: "reverse_charge",
        supplyType: "goods",
        client: { country: "GR", cvrNumber: "EL123456789" },
      }),
    ).toBe("eu_goods");
  });

  it("refuses an export that stays in the EU, but lets it be credited", () => {
    const input = { vatTreatment: "export", supplyType: "goods" } as const;
    expect(resolve({ ...input, client: danish })).toBe("exportInDenmark");
    expect(resolve({ ...input, client: german })).toBe("exportInsideEu");
    expect(resolve({ ...input, client: german, isCreditNote: true })).toBe(
      "export_goods",
    );
  });
});

describe("inferSupplyType", () => {
  it("knows services only when every line is time or driving", () => {
    const time = { timeEntryId: "a" };
    expect(inferSupplyType({ lines: [time, { lineKind: "mileage" }] })).toBe(
      "services",
    );
    expect(inferSupplyType({ lines: [time, {}] })).toBeNull();
    expect(inferSupplyType({ lines: [], timeEntries: [{}] })).toBe("services");
    expect(inferSupplyType({ lines: [] })).toBeNull();
  });
});

it("reads a case's rate and rejects unknown cases", () => {
  expect(vatCaseRate("rate_12.5")).toBe(12.5);
  expect(vatCaseRate("eu_goods")).toBe(0);
  expect(isVatCase("rate_5")).toBe(true);
  expect(isVatCase("rate_")).toBe(false);
  expect(isVatCase("eu_other")).toBe(false);
});

it("splits a VAT number written with spaces and dots", () => {
  expect(splitVatNumber("DE 123.456.789")).toEqual({
    country: "DE",
    number: "123456789",
  });
  expect(splitVatNumber("12345678")).toBeNull();
});

it("compares EU VAT numbers with and without the country", () => {
  expect(isSameVatNumber("DE 123 456 789", "DE123456789")).toBe(true);
  expect(isSameVatNumber("123456789", "DE123456789")).toBe(true);
  expect(isSameVatNumber("DK12345678", "DE123456789")).toBe(false);
  expect(isSameVatNumber("AT123456789", "DE123456789")).toBe(false);
  expect(isSameVatNumber(undefined, "DE123456789")).toBe(false);
});
