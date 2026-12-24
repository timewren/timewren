import { describe, expect, it } from "vitest";
import {
  amountDifferences,
  bookedRounding,
  dineroRoundingLimit,
  isPaidButRounding,
  isRoundingDifference,
  realDifferences,
} from "./provider-check";

const invoice = { net: 100.1, vat: 25.03, total: 125.13, currency: "DKK" };
const differs = (over: Partial<typeof invoice>, limit?: number) => {
  const differences = amountDifferences(invoice, { ...invoice, ...over });
  if (!differences) throw new Error("an amount is missing");
  return isRoundingDifference(differences, limit);
};

describe("isRoundingDifference", () => {
  it("accepts 0.01 per amount, counted in whole øre", () => {
    expect(differs({ vat: 25.02, total: 125.12 })).toBe(true);
    expect(differs({ net: 100.11, vat: 25.02 })).toBe(true);
    // 125.14 - 125.13 is a little more than 0.01 as floats.
    expect(125.14 - 125.13).toBeGreaterThan(0.01);
    expect(differs({ total: 125.14 })).toBe(true);
  });

  it("refuses 0.02 in any amount, and another currency", () => {
    expect(differs({ net: 100.12 })).toBe(false);
    expect(differs({ vat: 25.05 })).toBe(false);
    // Each part is 0.01 off, the total 0.02.
    expect(differs({ net: 100.11, vat: 25.04, total: 125.15 })).toBe(false);
    expect(differs({ currency: "EUR" })).toBe(false);
    expect(differs({ currency: "EUR", vat: 25.02 })).toBe(false);
  });

  it("lets VAT and total, but not net, differ by a larger limit", () => {
    expect(differs({ vat: 25.08, total: 125.18 }, 5)).toBe(true);
    expect(differs({ vat: 25.09, total: 125.19 }, 5)).toBe(false);
    expect(differs({ net: 100.11 }, 5)).toBe(true);
    expect(differs({ net: 100.12 }, 5)).toBe(false);
  });
});

describe("amountDifferences", () => {
  it("answers null when an amount or the currency is missing", () => {
    expect(amountDifferences(invoice, { ...invoice, vat: undefined })).toBe(
      null,
    );
    expect(
      amountDifferences(invoice, { ...invoice, currency: undefined }),
    ).toBe(null);
  });
});

describe("dineroRoundingLimit", () => {
  it.each([
    [0, 1],
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 2],
    [5, 2],
    [10, 5],
    [11, 5],
  ])("%s lines may differ by %s øre", (lines, ore) => {
    expect(dineroRoundingLimit(lines)).toBe(ore);
  });

  it("is what rounding every line can add up to, and never less", () => {
    // 25 % of an amount in øre ends in .00, .25, .50 or .75, so these four
    // amounts, and a discount of each, stand for every possible line.
    const amounts = [100, 101, 102, 103, -100, -101, -102, -103];
    const vat = (ore: number) => Math.sign(ore) * Math.round(Math.abs(ore) / 4);
    let largest = 0;
    const add = (left: number, from: number, net: number, vats: number) => {
      if (left === 0) {
        const off = Math.abs(vats - vat(net));
        if (net > 0) largest = Math.max(largest, off);
        return;
      }
      for (let i = from; i < amounts.length; i++) {
        add(left - 1, i, net + amounts[i], vats + vat(amounts[i]));
      }
    };
    for (let lines = 1; lines <= 7; lines++) {
      largest = 0;
      add(lines, 0, 0, 0);
      expect(largest).toBeLessThanOrEqual(dineroRoundingLimit(lines));
      expect(largest).toBe(Math.floor(lines / 2));
    }
  });
});

describe("bookedRounding", () => {
  const row = {
    amount: "100.10",
    vatTreatment: null,
    issuedVatRate: "25.00",
    issuedVatRegistered: true,
  };
  it("compares with what the customer was asked to pay, in øre", () => {
    expect(bookedRounding(row, 125.14)).toBe(1);
    expect(bookedRounding(row, 125.12)).toBe(-1);
    expect(bookedRounding(row, 125.13)).toBe(0);
    expect(bookedRounding(row, undefined)).toBe(0);
  });
  it("is not rounding above the limit", () => {
    expect(bookedRounding(row, 125.15)).toBe(0);
    expect(bookedRounding(row, 125.18, 5)).toBe(5);
    expect(bookedRounding(row, 125.19, 5)).toBe(0);
  });
  it("takes an invoice from before the issued values as ordinary", () => {
    const old = { ...row, issuedVatRate: null, issuedVatRegistered: null };
    expect(bookedRounding(old, 125.14)).toBe(1);
    expect(bookedRounding(old, 100.1)).toBe(0);
  });
  it("is never a credit note's, which nobody pays", () => {
    const credit = { ...row, amount: "-100.10" };
    expect(bookedRounding(credit, -125.14)).toBe(0);
    expect(bookedRounding(credit, -125.12)).toBe(0);
  });
  it("keeps 0.01 for an invoice with other VAT", () => {
    const other = { ...row, issuedVatRate: "12.00" };
    expect(bookedRounding(other, 112.12, 5)).toBe(1);
    expect(bookedRounding(other, 112.13, 5)).toBe(0);
  });
});

describe("isPaidButRounding", () => {
  it("needs the customer to have paid at least the PDF's total", () => {
    expect(isPaidButRounding(4, 0.04)).toBe(true);
    expect(isPaidButRounding(4, 0.01)).toBe(true);
    expect(isPaidButRounding(4, 0.05)).toBe(false);
    expect(isPaidButRounding(-1, -0.01)).toBe(true);
    // Booked 0.01 lower, and 0.01 of that is still open.
    expect(isPaidButRounding(-1, 0.01)).toBe(false);
  });
  it("says nothing without a rounding difference or an open amount", () => {
    expect(isPaidButRounding(0, 0)).toBe(false);
    expect(isPaidButRounding(4, undefined)).toBe(false);
  });
});

describe("realDifferences", () => {
  const totals = {
    currency: "DKK",
    vatRate: 25,
    showVat: true,
    subtotal: 100,
    vatAmount: 25,
    total: 125,
  };
  const there = (vat: number, productLines?: number) => ({
    amounts: { net: 100, vat, total: 100 + vat, currency: "DKK" },
    productLines,
  });
  const fields = (...args: Parameters<typeof realDifferences>) =>
    realDifferences(...args)?.map((d) => d.field);

  it("lets an ordinary invoice be rounded apart, in Dinero per line", () => {
    expect(fields("billy", totals, there(25.01))).toEqual([]);
    expect(fields("economic", totals, there(25.02, 10))).toEqual([
      "vat",
      "total",
    ]);
    expect(fields("dinero", totals, there(25.05, 10))).toEqual([]);
    expect(fields("dinero", totals, there(25.06, 10))).toEqual([
      "vat",
      "total",
    ]);
  });
  it("allows nothing on an invoice with other VAT", () => {
    const noVat = { ...totals, vatRate: 0, vatAmount: 0, total: 100 };
    expect(fields("dinero", noVat, there(0.01, 10))).toEqual(["vat", "total"]);
    expect(fields("billy", noVat, there(25))).toEqual(["vat", "total"]);
  });
  it("sees another currency, and does not guess a missing amount", () => {
    expect(fields("billy", { ...totals, currency: "EUR" }, there(25))).toEqual([
      "currency",
    ]);
    const { amounts } = there(25);
    expect(
      realDifferences("billy", totals, {
        amounts: { ...amounts, vat: undefined },
      }),
    ).toBeNull();
  });
});
