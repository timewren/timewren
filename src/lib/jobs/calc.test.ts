import { describe, expect, it } from "vitest";
import {
  expenseTotals,
  expenseUnitPrice,
  exVatFromInclVat,
  mapsUrl,
  markupFromPrices,
  mileageAmount,
  parseAmount,
  parseDecimalInput,
  sumKm,
  unitCostExVat,
  vatOf,
} from "./calc";

describe("expenseUnitPrice (avance)", () => {
  it("kostpris + avance i procent", () => {
    // 3 forskellige satser, så en forkert formel (fx kost × procent) giver
    // et andet tal i mindst ét tilfælde
    expect(expenseUnitPrice({ unitCost: 100, markupPercent: 25 })).toBe(125);
    expect(expenseUnitPrice({ unitCost: "79.95", markupPercent: "15" })).toBe(
      91.94,
    );
    expect(expenseUnitPrice({ unitCost: 200, markupPercent: 0 })).toBe(200);
  });

  it("uden avance sælges til kostpris", () => {
    expect(expenseUnitPrice({ unitCost: 349.5 })).toBe(349.5);
    expect(expenseUnitPrice({ unitCost: 349.5, markupPercent: null })).toBe(
      349.5,
    );
  });

  it("en indtastet salgspris vinder over avancen", () => {
    expect(
      expenseUnitPrice({ unitCost: 100, markupPercent: 50, unitPrice: 130 }),
    ).toBe(130);
  });

  it("negativ avance (rabat) giver aldrig en negativ pris", () => {
    expect(expenseUnitPrice({ unitCost: 100, markupPercent: -20 })).toBe(80);
    expect(expenseUnitPrice({ unitCost: 100, markupPercent: -100 })).toBe(0);
  });

  it("avancen kan regnes tilbage fra priserne", () => {
    expect(markupFromPrices(100, 125)).toBe(25);
    expect(markupFromPrices("80", "100")).toBe(25);
    expect(markupFromPrices(0, 100)).toBeNull();
  });
});

describe("expenseTotals (kost, salg, dækningsbidrag, købsmoms)", () => {
  it("ganger med antal og afrunder til øre", () => {
    expect(
      expenseTotals({
        quantity: 3,
        unitCost: "33.33",
        unitPrice: "41.66",
        vatRate: 25,
      }),
    ).toEqual({ cost: 99.99, sale: 124.98, margin: 24.99, inputVat: 25 });
  });

  it("momsfri post (0 %) har ingen købsmoms", () => {
    expect(
      expenseTotals({ quantity: 2, unitCost: 50, unitPrice: 60, vatRate: 0 })
        .inputVat,
    ).toBe(0);
  });
});

describe("moms", () => {
  it("vatOf og exVatFromInclVat er hinandens modsætning ved 25 %", () => {
    expect(vatOf(800, 25)).toBe(200);
    expect(exVatFromInclVat(1000, 25)).toBe(800);
    expect(exVatFromInclVat(99.95, 25)).toBe(79.96);
  });
});

describe("kørsel", () => {
  it("km × sats afrundet til øre", () => {
    expect(mileageAmount(42, "3.94")).toBe(165.48);
    expect(mileageAmount("12.5", 2.23)).toBe(27.88);
  });

  it("uden sats er beløbet 0", () => {
    expect(mileageAmount(42, null)).toBe(0);
    expect(mileageAmount(42, "")).toBe(0);
  });

  it("sumKm afrunder til én decimal som kolonnen", () => {
    // 0,1 + 0,2 er 0,30000000000000004 i JavaScript uden afrunding
    expect(sumKm([{ km: "0.1" }, { km: 0.2 }])).toBe(0.3);
  });
});

describe("parseDecimalInput (formular og API)", () => {
  it("dansk tusindtal og decimalkomma", () => {
    expect(parseDecimalInput("1.234,56")).toBe(1234.56);
    expect(parseDecimalInput("1234,56")).toBe(1234.56);
    expect(parseDecimalInput(" 79,95 ")).toBe(79.95);
    expect(parseDecimalInput("12.345.678,9")).toBe(12345678.9);
  });

  it("punktum som decimaltegn uden komma (app, engelsk tastatur)", () => {
    expect(parseDecimalInput("12.5")).toBe(12.5);
    expect(parseDecimalInput("42")).toBe(42);
    expect(parseDecimalInput(3.94)).toBe(3.94);
  });

  it("afviser alt, der ikke er et helt tal", () => {
    for (const bad of [
      "",
      "12abc",
      "1,2,3",
      "1.23.4",
      "1.2345,6",
      "abc",
      ",",
    ]) {
      expect(parseDecimalInput(bad)).toBeNull();
    }
    expect(parseDecimalInput(Number.NaN)).toBeNull();
  });
});

describe("unitCostExVat", () => {
  it("omregner kun en kvittering inkl. moms, med den valgte sats", () => {
    expect(unitCostExVat(125, true, 25)).toBe(100);
    expect(unitCostExVat(125, true, 0)).toBe(125);
    expect(unitCostExVat(99.999, false, 25)).toBe(100);
  });
});

describe("hjælpere", () => {
  it("parseAmount tåler tomme og ugyldige værdier", () => {
    expect(parseAmount(null)).toBe(0);
    expect(parseAmount("")).toBe(0);
    expect(parseAmount("abc")).toBe(0);
    expect(parseAmount("12.5")).toBe(12.5);
  });

  it("mapsUrl koder adressen", () => {
    expect(mapsUrl(" Vestergade 12, 8000 Aarhus C ")).toBe(
      "https://www.google.com/maps/search/?api=1&query=Vestergade%2012%2C%208000%20Aarhus%20C",
    );
  });
});
