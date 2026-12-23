import { describe, expect, it } from "vitest";
import {
  buildJobInvoiceLines,
  type JobInvoiceSource,
  type JobInvoiceTexts,
} from "./billing";

const texts: JobInvoiceTexts = {
  time: (e) => `T ${e.date} ${e.description ?? ""}`,
  material: (e) => `M ${e.description}`,
  mileage: (e) => `K ${e.km}`,
  fixedPrice: () => "Fast pris",
  onAccount: () => "A conto",
  fixedPriceRemainder: () => "Rest fast pris",
};

const source: JobInvoiceSource = {
  entries: [
    {
      id: "t2",
      date: "2026-12-03",
      description: "Gulv",
      hours: "2.5",
      rate: "520",
    },
    {
      id: "t1",
      date: "2026-12-01",
      description: "Nedrivning",
      hours: 4,
      rate: 520,
    },
  ],
  expenses: [
    {
      id: "m1",
      date: "2026-12-02",
      description: "Gips 13 mm",
      quantity: "6",
      unit: "stk",
      unitPrice: "91.94",
    },
  ],
  mileage: [
    {
      id: "k1",
      date: "2026-12-01",
      km: "42",
      ratePerKm: "3.94",
      purpose: null,
    },
    // Ingen sats på turen: organisationens sats bruges
    { id: "k2", date: "2026-12-03", km: "10", ratePerKm: null, purpose: null },
  ],
};

describe("buildJobInvoiceLines: tid og materialer", () => {
  it("samler tid, materialer og kørsel med beløb og kilde-id'er", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "time_and_materials",
      fallbackRatePerKm: "2.00",
    });
    expect(r.lines.map((l) => [l.lineKind, l.amount])).toEqual([
      ["time", "2080.00"], // 4 × 520, ældste først
      ["time", "1300.00"], // 2,5 × 520
      ["material", "551.64"], // 6 × 91,94
      ["mileage", "165.48"], // 42 × 3,94
      ["mileage", "20.00"], // 10 × 2,00 (organisationens sats)
    ]);
    expect(
      r.lines.map((l) => l.timeEntryId ?? l.expenseId ?? l.mileageEntryId),
    ).toEqual(["t1", "t2", "m1", "k1", "k2"]);
    expect(r.lines.map((l) => l.sortOrder)).toEqual([0, 1, 2, 3, 4]);
    expect(r.total).toBe(4117.12);
    expect(r.skippedMileageIds).toEqual([]);
  });

  it("ture uden sats springes over og meldes", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "time_and_materials",
      fallbackRatePerKm: null,
    });
    expect(r.skippedMileageIds).toEqual(["k2"]);
    expect(r.lines.filter((l) => l.lineKind === "mileage")).toHaveLength(1);
  });
});

describe("buildJobInvoiceLines: fast pris", () => {
  it("én linje med projektets faste pris, ingen tidslinjer", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "fixed_price",
      fallbackRatePerKm: "2",
      fixedPrice: "45000",
    });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({
      lineKind: "fixed_price",
      amount: "45000.00",
      timeEntryId: null,
    });
    expect(r.total).toBe(45000);
  });

  it("a conto-beløb vinder over den faste pris", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "fixed_price",
      fallbackRatePerKm: "2",
      fixedPrice: "45000",
      onAccountAmount: 15000,
    });
    expect(r.lines.map((l) => [l.lineKind, l.amount])).toEqual([
      ["on_account", "15000.00"],
    ]);
  });

  it("slutafregning efter a conto fakturerer kun resten", () => {
    // 45.000 kr. fast pris, 15.000 kr. a conto allerede faktureret
    const r = buildJobInvoiceLines(source, texts, {
      mode: "fixed_price",
      fallbackRatePerKm: "2",
      fixedPrice: "45000",
      fixedPriceInvoiced: 15000,
    });
    expect(r.lines.map((l) => [l.lineKind, l.description, l.amount])).toEqual([
      ["fixed_price", "Rest fast pris", "30000.00"],
    ]);
    expect(r.fixedPriceRemaining).toBe(30000);
  });

  it("er hele prisen faktureret, er der intet at fakturere", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "fixed_price",
      fallbackRatePerKm: "2",
      fixedPrice: "45000",
      fixedPriceInvoiced: 45000,
    });
    expect(r.lines).toEqual([]);
    expect(r.fixedPriceRemaining).toBe(0);
  });

  it("a conto over resten giver ingen linje og en markering", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "fixed_price",
      fallbackRatePerKm: "2",
      fixedPrice: "45000",
      fixedPriceInvoiced: 40000,
      onAccountAmount: 15000,
    });
    expect(r.lines).toEqual([]);
    expect(r.onAccountExceedsRemaining).toBe(true);
  });

  it("ekstra materialer og kørsel kan tages med", () => {
    const r = buildJobInvoiceLines(source, texts, {
      mode: "fixed_price",
      fallbackRatePerKm: "2",
      fixedPrice: "45000",
      includeExtras: true,
    });
    expect(r.lines.map((l) => l.lineKind)).toEqual([
      "fixed_price",
      "material",
      "mileage",
      "mileage",
    ]);
    expect(r.total).toBe(45737.12);
  });
});
