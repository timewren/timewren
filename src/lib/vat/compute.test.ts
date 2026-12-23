import { describe, expect, it } from "vitest";
import {
  computeVatOverview,
  daysUntilDeadline,
  formatDanishDate,
  getNextDeadlineForPeriod,
  getPeriodToSettle,
  getQuarterDeadline,
  getVatPeriodForDate,
  getVatQuarter,
} from "./compute";

// -------------------------------------------------------------------------
// Helper: build a fake invoice
// -------------------------------------------------------------------------
function inv(isoDate: string, amountExVat: number) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return {
    issueDate: new Date(year, month - 1, day),
    amountExVat,
    vat: amountExVat * 0.25,
  };
}

// -------------------------------------------------------------------------
// getVatQuarter
// -------------------------------------------------------------------------
describe("getVatQuarter", () => {
  it("January → Q1", () => {
    const q = getVatQuarter(new Date(2026, 0, 1));
    expect(q.quarter).toBe(1);
    expect(q.label).toBe("Q1 2026");
    expect(q.from).toBe("2026-01-01");
    expect(q.to).toBe("2026-03-31");
  });

  it("March 31 → Q1", () => {
    const q = getVatQuarter(new Date(2026, 2, 31));
    expect(q.quarter).toBe(1);
  });

  it("April 1 → Q2", () => {
    const q = getVatQuarter(new Date(2026, 3, 1));
    expect(q.quarter).toBe(2);
    expect(q.label).toBe("Q2 2026");
    expect(q.from).toBe("2026-04-01");
    expect(q.to).toBe("2026-06-30");
  });

  it("June 30 → Q2", () => {
    const q = getVatQuarter(new Date(2026, 5, 30));
    expect(q.quarter).toBe(2);
  });

  it("July 1 → Q3", () => {
    const q = getVatQuarter(new Date(2026, 6, 1));
    expect(q.quarter).toBe(3);
    expect(q.label).toBe("Q3 2026");
    expect(q.from).toBe("2026-07-01");
    expect(q.to).toBe("2026-09-30");
  });

  it("October 1 → Q4", () => {
    const q = getVatQuarter(new Date(2026, 9, 1));
    expect(q.quarter).toBe(4);
    expect(q.label).toBe("Q4 2026");
    expect(q.from).toBe("2026-10-01");
    expect(q.to).toBe("2026-12-31");
  });

  it("December 31 → Q4", () => {
    const q = getVatQuarter(new Date(2026, 11, 31));
    expect(q.quarter).toBe(4);
  });
});

// -------------------------------------------------------------------------
// getQuarterDeadline
// -------------------------------------------------------------------------
describe("getQuarterDeadline", () => {
  it.each([
    [new Date(2026, 0, 15), "1. juni 2026"],
    [new Date(2026, 4, 1), "1. september 2026"],
    [new Date(2026, 7, 1), "1. december 2026"],
    [new Date(2026, 10, 1), "1. marts 2027"],
  ])("%s → %s", (date, deadline) => {
    expect(formatDanishDate(getQuarterDeadline(getVatQuarter(date)))).toBe(
      deadline,
    );
  });
});

// -------------------------------------------------------------------------
// daysUntilDeadline
// -------------------------------------------------------------------------
describe("daysUntilDeadline", () => {
  it("returns 0 when today IS the deadline", () => {
    const today = new Date(2026, 3, 20); // 20. april 2026
    const deadline = new Date(2026, 3, 20);
    expect(daysUntilDeadline(today, deadline)).toBe(0);
  });

  it("returns positive when deadline is in the future", () => {
    const today = new Date(2026, 3, 1); // 1. april
    const deadline = new Date(2026, 3, 20); // 20. april
    expect(daysUntilDeadline(today, deadline)).toBe(19);
  });

  it("returns negative when deadline is past", () => {
    const today = new Date(2026, 3, 21); // 21. april
    const deadline = new Date(2026, 3, 20); // 20. april
    expect(daysUntilDeadline(today, deadline)).toBe(-1);
  });

  it("handles year boundary (Q4 deadline in next year)", () => {
    const today = new Date(2026, 11, 31); // 31. december 2026
    const deadline = new Date(2027, 0, 20); // 20. januar 2027
    expect(daysUntilDeadline(today, deadline)).toBe(20);
  });
});

// -------------------------------------------------------------------------
// computeVatOverview — happy path
// -------------------------------------------------------------------------
describe("computeVatOverview — Q2 2026", () => {
  // After the Q1 deadline (1. juni), so Q2 (april-jun) is the one to settle
  const today = new Date(2026, 5, 19); // 19. juni 2026

  const invoices = [
    // Q1 2026 invoices (should count in YTD but NOT in current period)
    inv("2026-01-15", 10_000),
    inv("2026-03-31", 5_000),
    // Q2 2026 invoices (should count in both YTD and current period)
    inv("2026-04-01", 20_000),
    inv("2026-04-19", 8_000),
    // Last year — should NOT count in YTD
    inv("2025-12-31", 100_000),
  ];

  const result = computeVatOverview({ invoices, today });

  it("ytdInvoicedExVat includes Q1 + Q2 invoices only", () => {
    // 10000 + 5000 + 20000 + 8000 = 43000
    expect(result.ytdInvoicedExVat).toBe(43_000);
  });

  it("ytdVat is 25% of YTD invoiced", () => {
    expect(result.ytdVat).toBe(10_750);
  });

  it("currentPeriod label is Q2 2026", () => {
    expect(result.currentPeriod.label).toBe("Q2 2026");
  });

  it("currentPeriod.invoicedExVat is Q2 invoices only", () => {
    // 20000 + 8000 = 28000
    expect(result.currentPeriod.invoicedExVat).toBe(28_000);
  });

  it("currentPeriod.vat is 25% of period invoiced", () => {
    expect(result.currentPeriod.vat).toBe(7_000);
  });

  it("currentPeriod.from is 2026-04-01", () => {
    expect(result.currentPeriod.from).toBe("2026-04-01");
  });

  it("currentPeriod.to is 2026-06-30", () => {
    expect(result.currentPeriod.to).toBe("2026-06-30");
  });

  it("nextDeadline.daysUntil is 74 (Q2 deadline is 1. september, today is 19. juni)", () => {
    expect(result.nextDeadline.daysUntil).toBe(74);
  });

  it("nextDeadline.periodLabel is Q2 2026", () => {
    expect(result.nextDeadline.periodLabel).toBe("Q2 2026");
  });

  it("recommendedSavings equals currentPeriod.vat", () => {
    expect(result.recommendedSavings).toBe(result.currentPeriod.vat);
  });
});

// -------------------------------------------------------------------------
// computeVatOverview — Q4 2026 (year-boundary deadline)
// -------------------------------------------------------------------------
describe("computeVatOverview — Q4 2026 year boundary", () => {
  const today = new Date(2026, 11, 2); // the day after the Q3 deadline

  const invoices = [
    inv("2026-10-15", 50_000),
    inv("2026-11-30", 30_000),
    // Q3 same year — YTD yes, current period no
    inv("2026-09-30", 10_000),
  ];

  const result = computeVatOverview({ invoices, today });

  it("currentPeriod label is Q4 2026", () => {
    expect(result.currentPeriod.label).toBe("Q4 2026");
  });

  it("nextDeadline is 1. marts 2027", () => {
    expect(result.nextDeadline.label).toBe("1. marts 2027");
  });

  it("ytdVat includes Q1-Q4 invoices", () => {
    // 50000 + 30000 + 10000 = 90000 YTD, VAT = 22500
    expect(result.ytdVat).toBe(22_500);
  });

  it("currentPeriod.vat is Q4 only", () => {
    // 50000 + 30000 = 80000, VAT = 20000
    expect(result.currentPeriod.vat).toBe(20_000);
  });
});

// -------------------------------------------------------------------------
// computeVatOverview — empty state
// -------------------------------------------------------------------------
describe("computeVatOverview — no invoices", () => {
  const today = new Date(2026, 5, 19); // after the deadline for Q1, so Q2 is shown
  const result = computeVatOverview({ invoices: [], today });

  it("ytdInvoicedExVat is 0", () => {
    expect(result.ytdInvoicedExVat).toBe(0);
  });

  it("ytdVat is 0", () => {
    expect(result.ytdVat).toBe(0);
  });

  it("currentPeriod.vat is 0", () => {
    expect(result.currentPeriod.vat).toBe(0);
  });

  it("recommendedSavings is 0", () => {
    expect(result.recommendedSavings).toBe(0);
  });
});

// -------------------------------------------------------------------------
// formatDanishDate
// -------------------------------------------------------------------------
describe("formatDanishDate", () => {
  it("formats a date in Danish long format", () => {
    const d = new Date(2026, 6, 20); // 20. juli 2026
    const formatted = formatDanishDate(d);
    // The string should include the year and "juli"
    expect(formatted).toContain("2026");
    expect(formatted).toContain("juli");
    expect(formatted).toContain("20");
  });

  it("formats Q4 deadline (20. januar 2027)", () => {
    const d = new Date(2027, 0, 20);
    const formatted = formatDanishDate(d);
    expect(formatted).toContain("2027");
    expect(formatted).toContain("januar");
  });
});

// =========================================================================
// New multi-period API
// =========================================================================

describe("getVatPeriodForDate — monthly", () => {
  it("15. april → April 2026", () => {
    const p = getVatPeriodForDate(new Date(2026, 3, 15), "monthly");
    expect(p.kind).toBe("monthly");
    expect(p.label).toBe("April 2026");
    expect(p.from).toBe("2026-04-01");
    expect(p.to).toBe("2026-04-30");
    expect(p.ordinal).toBe(4);
  });

  it("31. december → December 2026 ends on last day", () => {
    const p = getVatPeriodForDate(new Date(2026, 11, 31), "monthly");
    expect(p.from).toBe("2026-12-01");
    expect(p.to).toBe("2026-12-31");
  });

  it("leap-year February ends on 29th in 2028", () => {
    const p = getVatPeriodForDate(new Date(2028, 1, 10), "monthly");
    expect(p.to).toBe("2028-02-29");
  });
});

describe("getVatPeriodForDate — semi_annual", () => {
  it("15. mars → H1 2026", () => {
    const p = getVatPeriodForDate(new Date(2026, 2, 15), "semi_annual");
    expect(p.label).toBe("H1 2026");
    expect(p.from).toBe("2026-01-01");
    expect(p.to).toBe("2026-06-30");
    expect(p.ordinal).toBe(1);
  });

  it("1. juli → H2 2026", () => {
    const p = getVatPeriodForDate(new Date(2026, 6, 1), "semi_annual");
    expect(p.label).toBe("H2 2026");
    expect(p.from).toBe("2026-07-01");
    expect(p.to).toBe("2026-12-31");
    expect(p.ordinal).toBe(2);
  });
});

// The deadlines published on skat.dk for 2027/28 (read 22 December 2026).
describe("getNextDeadlineForPeriod — skat.dk's table", () => {
  it.each([
    ["monthly", 2026, 10, "25. november 2026"],
    ["monthly", 2026, 11, "28. december 2026"],
    ["monthly", 2026, 12, "25. januar 2027"],
    ["monthly", 2027, 1, "25. februar 2027"],
    ["monthly", 2027, 2, "30. marts 2027"],
    ["monthly", 2027, 3, "26. april 2027"],
    ["monthly", 2027, 4, "25. maj 2027"],
    ["monthly", 2027, 5, "25. juni 2027"],
    ["monthly", 2027, 6, "18. august 2027"],
    ["monthly", 2027, 7, "25. august 2027"],
    ["monthly", 2027, 8, "27. september 2027"],
    ["monthly", 2027, 9, "25. oktober 2027"],
    ["monthly", 2027, 10, "25. november 2027"],
    ["monthly", 2027, 11, "27. december 2027"],
    ["monthly", 2027, 12, "25. januar 2028"],
    ["monthly", 2028, 1, "25. februar 2028"],
    ["monthly", 2028, 2, "27. marts 2028"],
    ["quarterly", 2026, 3, "1. december 2026"],
    ["quarterly", 2026, 4, "1. marts 2027"],
    ["quarterly", 2027, 1, "1. juni 2027"],
    ["quarterly", 2027, 2, "1. september 2027"],
    ["quarterly", 2027, 3, "1. december 2027"],
    ["quarterly", 2027, 4, "1. marts 2028"],
    ["quarterly", 2028, 1, "1. juni 2028"],
    ["semi_annual", 2026, 2, "1. marts 2027"],
    ["semi_annual", 2027, 1, "1. september 2027"],
    ["semi_annual", 2027, 2, "1. marts 2028"],
    ["semi_annual", 2028, 1, "1. september 2028"],
  ] as const)("%s %i/%i → %s", (kind, year, ordinal, deadline) => {
    expect(
      formatDanishDate(getNextDeadlineForPeriod({ kind, year, ordinal })),
    ).toBe(deadline);
  });
});

describe("getPeriodToSettle", () => {
  const label = (date: Date, kind: Parameters<typeof getPeriodToSettle>[1]) =>
    getPeriodToSettle(date, kind).label;

  it("shows the finished period until its deadline has passed", () => {
    expect(label(new Date(2026, 11, 31), "quarterly")).toBe("Q4 2026");
    expect(label(new Date(2027, 2, 1), "quarterly")).toBe("Q4 2026");
    expect(label(new Date(2027, 2, 2), "quarterly")).toBe("Q1 2027");
    expect(label(new Date(2027, 2, 1), "semi_annual")).toBe("H2 2026");
    expect(label(new Date(2027, 2, 2), "semi_annual")).toBe("H1 2027");
  });

  it("shows the oldest of two open months (June and July in August)", () => {
    expect(label(new Date(2027, 7, 10), "monthly")).toBe("Juni 2027");
    expect(label(new Date(2027, 7, 19), "monthly")).toBe("Juli 2027");
    expect(label(new Date(2027, 7, 26), "monthly")).toBe("August 2027");
  });
});

describe("computeVatOverview — respects vatPeriod", () => {
  const invoices = [inv("2026-04-10", 10000), inv("2026-05-05", 5000)];

  it("monthly: April period includes only April invoice", () => {
    const result = computeVatOverview({
      invoices,
      today: new Date(2026, 3, 28), // the day after March's deadline
      vatPeriod: "monthly",
    });
    expect(result.periodKind).toBe("monthly");
    expect(result.currentPeriod.label).toBe("April 2026");
    expect(result.currentPeriod.invoicedExVat).toBe(10000);
    expect(result.currentPeriod.vat).toBe(2500);
    expect(result.nextDeadline.label).toBe("26. maj 2026");
  });

  it("quarterly: Q2 period includes both invoices", () => {
    const result = computeVatOverview({
      invoices,
      today: new Date(2026, 5, 20),
      vatPeriod: "quarterly",
    });
    expect(result.periodKind).toBe("quarterly");
    expect(result.currentPeriod.label).toBe("Q2 2026");
    expect(result.currentPeriod.invoicedExVat).toBe(15000);
    expect(result.currentPeriod.vat).toBe(3750);
  });

  it("semi_annual: H1 period includes both invoices", () => {
    const result = computeVatOverview({
      invoices,
      today: new Date(2026, 3, 20),
      vatPeriod: "semi_annual",
    });
    expect(result.periodKind).toBe("semi_annual");
    expect(result.currentPeriod.label).toBe("H1 2026");
    expect(result.currentPeriod.invoicedExVat).toBe(15000);
    expect(result.nextDeadline.label).toBe("1. september 2026");
  });

  it("includes the finished period's invoices from last year, not in the year total", () => {
    const result = computeVatOverview({
      invoices: [inv("2026-12-15", 8000), inv("2027-01-10", 1000)],
      today: new Date(2027, 0, 20),
      vatPeriod: "quarterly",
    });
    expect(result.currentPeriod).toMatchObject({
      label: "Q4 2026",
      vat: 2000,
      isOngoing: false,
    });
    expect(result.ytdVat).toBe(250);
  });

  it("defaults to quarterly when vatPeriod is not supplied", () => {
    const result = computeVatOverview({
      invoices,
      today: new Date(2026, 5, 20),
    });
    expect(result.periodKind).toBe("quarterly");
    expect(result.currentPeriod.label).toBe("Q2 2026");
  });
});

describe("computeVatOverview — invoices without Danish VAT", () => {
  const today = new Date(2026, 5, 19); // after the deadline for Q1, so Q2 is shown

  it("adds no VAT for reverse charge and export, but counts the amount", () => {
    const result = computeVatOverview({
      today,
      invoices: [
        inv("2026-04-02", 10_000),
        { ...inv("2026-04-03", 4_000), vat: 0 },
        { ...inv("2026-04-04", 2_000), vat: 0 },
        inv("2026-04-05", 1_000),
      ],
    });
    expect(result.currentPeriod.invoicedExVat).toBe(17_000);
    expect(result.currentPeriod.vat).toBe(2_750);
    expect(result.ytdVat).toBe(2_750);
    expect(result.recommendedSavings).toBe(2_750);
  });

  it("a credit note reverses exactly the VAT of its invoice", () => {
    const result = computeVatOverview({
      today,
      invoices: [
        inv("2026-04-02", 10_000),
        inv("2026-04-03", -10_000),
        { ...inv("2026-04-04", 4_000), vat: 0 },
        { ...inv("2026-04-05", -4_000), vat: 0 },
      ],
    });
    expect(result.currentPeriod.invoicedExVat).toBe(0);
    expect(result.currentPeriod.vat).toBe(0);
  });
});
