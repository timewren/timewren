import { describe, expect, it } from "vitest";
import { amountDifferences, withoutSign } from "./provider-check";
import {
  chooseVatOption,
  readVatChoices,
  type VatOption,
} from "./provider-vat";

const option = (id: string, vatCode: string | null, rate = 0): VatOption => ({
  id,
  name: id,
  vatCode,
  vatName: null,
  rate,
});

describe("chooseVatOption", () => {
  const base = { provider: "billy", vatCase: "eu_services" } as const;

  it("never lets a 0 % rate decide by itself", () => {
    const options = [option("a", "x"), option("b", "y", 25)];
    expect(chooseVatOption({ ...base, options, defaultId: "a" })).toEqual({
      status: "choose",
      options: [options[0]],
    });
  });

  it("uses the saved choice only while it leads to the same VAT", () => {
    const saved = { id: "a", vatCode: "x" };
    const same = [option("a", "x"), option("b", "x")];
    expect(chooseVatOption({ ...base, options: same, saved })).toMatchObject({
      status: "ok",
      option: { id: "a" },
    });
    for (const changed of [option("a", "z"), option("a", "x", 25)]) {
      expect(
        chooseVatOption({ ...base, options: [changed], saved }).status,
      ).toBe("choose");
    }
  });

  it("knows Dinero's documented codes, unless two accounts share one", () => {
    const input = { provider: "dinero", vatCase: "eu_services" } as const;
    const options = [option("1", "UEUY"), option("2", "UEUV")];
    expect(chooseVatOption({ ...input, options })).toMatchObject({
      option: { id: "1" },
    });
    const two = [...options, option("3", "UEUY")];
    expect(chooseVatOption({ ...input, options: two }).status).toBe("choose");
    expect(
      chooseVatOption({ ...input, options: two, defaultId: "3" }),
    ).toMatchObject({ option: { id: "3" } });
  });

  it("finds the place without a VAT code for an unregistered seller", () => {
    expect(
      chooseVatOption({
        provider: "economic",
        vatCase: "not_registered",
        options: [option("4|10", null), option("2|10", "UY0")],
      }),
    ).toMatchObject({ option: { id: "4|10" } });
  });

  it("uses the only place with a special rate", () => {
    expect(
      chooseVatOption({
        provider: "billy",
        vatCase: "rate_12",
        options: [option("a", "x", 12), option("b", "y", 25)],
      }),
    ).toMatchObject({ option: { id: "a" } });
  });
});

it("reads saved choices per provider and drops what it cannot read", () => {
  const stored = {
    billy: { eu_goods: { id: "p", vatCode: null }, wrong: { id: "p" } },
    dinero: "broken",
  };
  expect(readVatChoices(stored, "billy")).toEqual({
    eu_goods: { id: "p", vatCode: null },
  });
  expect(readVatChoices(stored, "dinero")).toEqual({});
  expect(readVatChoices(null, "economic")).toEqual({});
});

describe("amountDifferences", () => {
  const invoice = { net: 100, vat: 25, total: 125, currency: "DKK" };

  it("compares to the øre and names each difference", () => {
    expect(amountDifferences(invoice, { ...invoice, net: 100.001 })).toEqual(
      [],
    );
    expect(
      amountDifferences(invoice, {
        net: 100,
        vat: 24.99,
        total: 124.99,
        currency: "EUR",
      })?.map((d) => d.field),
    ).toEqual(["vat", "total", "currency"]);
  });

  it("is not a match when an amount or the currency is missing", () => {
    expect(amountDifferences(invoice, { ...invoice, vat: undefined })).toBe(
      null,
    );
    expect(
      amountDifferences(invoice, { ...invoice, currency: undefined }),
    ).toBe(null);
  });

  it("can compare without the sign", () => {
    const credit = { net: -100, vat: -25, total: -125, currency: "DKK" };
    expect(amountDifferences(invoice, withoutSign(credit))).toEqual([]);
  });
});
