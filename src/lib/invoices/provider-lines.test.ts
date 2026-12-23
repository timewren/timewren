import { describe, expect, it } from "vitest";
import { entryInvoiceLines } from "@/lib/invoicing/entry-lines";
import {
  creditedPlaces,
  fillLineTemplate,
  type ProviderEntry,
  type ProviderInvoice,
  type ProviderLine,
  providerInvoiceLines,
} from "./provider-lines";

function entry(over: Partial<ProviderEntry> & { id: string }): ProviderEntry {
  return {
    date: new Date("2026-11-03T10:00:00Z"),
    hours: "10.00",
    billableRate: "500.00",
    description: "Design",
    notes: null,
    prepaidPackageId: null,
    project: { name: "Site" },
    ...over,
  };
}

function invoice(
  entries: ProviderEntry[],
  extra: Partial<ProviderInvoice<ProviderEntry>["lines"][number]>[] = [],
  over: Partial<ProviderInvoice<ProviderEntry>> = {},
): ProviderInvoice<ProviderEntry> {
  const lines = [
    ...entryInvoiceLines(entries),
    ...extra.map((line, i) => ({
      description: "Fast pris",
      quantity: "1.00",
      unitPrice: "2000.00",
      amount: "2000.00",
      timeEntryId: null,
      sortOrder: 100 + i,
      ...line,
    })),
  ];
  const amount = lines.reduce((sum, l) => sum + Number(l.amount), 0);
  return {
    amount: amount.toFixed(2),
    notes: null,
    lines,
    timeEntries: entries,
    ...over,
  };
}

const perEntry = {
  lineType: "per_entry" as const,
  describeEntry: (e: ProviderEntry, hours: number) =>
    `${e.description} ${hours} t`,
};
const combined = { ...perEntry, lineType: "combined" as const };

function total(lines: ProviderLine[]) {
  const cents = lines.reduce(
    (sum, l) => sum + Math.round(l.quantity * l.unitPrice * 100),
    0,
  );
  return cents / 100;
}

describe("providerInvoiceLines", () => {
  it("sends fixed lines and discounts along with the time", () => {
    const inv = invoice(
      [entry({ id: "a" })],
      [{}, { description: "Rabat", unitPrice: "-500.00", amount: "-500.00" }],
    );
    const lines = providerInvoiceLines(inv, perEntry);
    expect(lines).toEqual([
      {
        description: "Design 10 t",
        quantity: 10,
        unitPrice: 500,
        unit: "hours",
        prepaid: false,
      },
      {
        description: "Fast pris",
        quantity: 1,
        unitPrice: 2000,
        unit: "parts",
        prepaid: false,
      },
      {
        description: "Rabat",
        quantity: 1,
        unitPrice: -500,
        unit: "parts",
        prepaid: false,
      },
    ]);
    expect(total(lines)).toBe(6500);
  });

  it("uses the hours, price and text edited on the invoice", () => {
    const inv = invoice([entry({ id: "a" })]);
    inv.lines[0] = {
      ...inv.lines[0],
      description: "Aftalt arbejde",
      quantity: "8.00",
      unitPrice: "450.00",
      amount: "3600.00",
    };
    expect(providerInvoiceLines(inv, perEntry)).toMatchObject([
      { description: "Aftalt arbejde", quantity: 8, unitPrice: 450 },
    ]);
  });

  it("combines the time lines only, at the rate that gives their total", () => {
    const inv = invoice(
      [
        entry({ id: "a", hours: "2.00" }),
        entry({ id: "b", hours: "2.00", billableRate: "700.00" }),
      ],
      [{}],
    );
    const lines = providerInvoiceLines(inv, combined);
    expect(lines).toMatchObject([
      {
        description: "Design 2 t\nDesign 2 t",
        quantity: 4,
        unitPrice: 600,
        unit: "hours",
      },
      { description: "Fast pris", quantity: 1, unitPrice: 2000 },
    ]);
    expect(total(lines)).toBe(4400);
  });

  it("keeps the total when no two-decimal rate gives it", () => {
    const inv = invoice([
      entry({ id: "a", hours: "1.00", billableRate: "100.00" }),
      entry({ id: "b", hours: "2.00", billableRate: "0.00" }),
    ]);
    expect(providerInvoiceLines(inv, combined)).toMatchObject([
      { quantity: 1, unitPrice: 100, unit: "parts" },
    ]);
  });

  it("sends a line whose amount was set by hand as one unit", () => {
    const inv = invoice([], [{ quantity: "3.00", amount: "5000.00" }]);
    expect(providerInvoiceLines(inv, perEntry)).toMatchObject([
      { quantity: 1, unitPrice: 5000 },
    ]);
  });

  it("splits an invoice without lines into its entries, if they add up", () => {
    const entries = [
      entry({ id: "b", date: new Date("2026-11-04T10:00:00Z"), hours: "1.00" }),
      entry({ id: "a", hours: "2.00", prepaidPackageId: "p" }),
    ];
    const inv = invoice(entries, [], { lines: [] });
    expect(providerInvoiceLines(inv, perEntry)).toMatchObject([
      { quantity: 2, unitPrice: 500, prepaid: true },
      { quantity: 1, unitPrice: 500, prepaid: false },
    ]);

    // The amount was agreed as something else: the PDF's total wins.
    expect(
      providerInvoiceLines({ ...inv, amount: "1200.00" }, perEntry),
    ).toMatchObject([
      {
        description: "Design 2 t\nDesign 1 t",
        quantity: 1,
        unitPrice: 1200,
        unit: "parts",
      },
    ]);
  });

  it("sends an invoice with only an amount as one line", () => {
    const inv = invoice([], [], {
      lines: [],
      amount: "1500.00",
      notes: "Workshop",
    });
    expect(providerInvoiceLines(inv, combined)).toMatchObject([
      { description: "Workshop", quantity: 1, unitPrice: 1500 },
    ]);
  });
});

describe("fillLineTemplate", () => {
  it("fills every variable and leaves dollar signs in texts alone", () => {
    expect(
      fillLineTemplate(
        "{{beskrivelse}} | {{dato}} | {{tidsforbrug}} | {{tid}} | {{projekt}} | {{klient}} | {{detaljer}}",
        entry({ id: "a", description: "Pris $& {{tid}}", notes: "Note" }),
        1.5,
        "Kunde",
      ),
    ).toBe(
      "Pris $& {{tid}} | 3.11.2026 | 1 t, 30 min | 01:30 | Site | Kunde | Note",
    );
  });
});

describe("creditedPlaces", () => {
  const line = (description: string, quantity: number, unitPrice: number) => ({
    description,
    quantity,
    unitPrice,
  });
  const booked = [
    { ...line("Design", 2, 500), place: "time" },
    { ...line("Design", 1, 800), place: "card" },
    { ...line("Fast pris", 1, 2000), place: "time" },
  ];

  it("gives every line the invoice's only place", () => {
    const [first, , third] = booked;
    const text = { ...line("Bemærk", 1, 0), place: undefined };
    expect(
      creditedPlaces([line("Nedslag", 1, 10)], [first, third, text]),
    ).toEqual(["time"]);
  });

  it("matches the text, then the size, whatever the sign", () => {
    expect(
      creditedPlaces(
        [
          line("Fast\r\npris ", 0.5, 2000),
          line("Design", -1, 800),
          line("Design", 2, -500),
        ],
        booked,
      ),
    ).toEqual(["time", "card", "time"]);
  });

  it("does not guess from the size alone or between equal lines", () => {
    const twin = { ...line("Design", 2, 500), place: "card" };
    expect(
      creditedPlaces(
        [line("Nedslag", 1, 800), line("Design", 2, 500)],
        [...booked, twin],
      ),
    ).toEqual([null, null]);
  });
});
