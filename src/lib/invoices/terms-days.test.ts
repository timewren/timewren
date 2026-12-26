import { describe, expect, it } from "vitest";
import { exportTermsDays, invoiceTermsDays } from "./terms-days";

const dates = (issueDate: string, dueDate: string | null) => ({
  issueDate: new Date(issueDate),
  dueDate: dueDate === null ? null : new Date(dueDate),
});

describe("invoiceTermsDays", () => {
  it.each([
    ["2026-11-01", "2026-12-01", 30],
    ["2026-11-01", "2026-11-01", 0],
    // Across the changes to winter and summer time.
    ["2026-10-20", "2026-11-03", 14],
    ["2027-03-20", "2027-04-03", 14],
  ])("counts calendar days from %s to %s", (issue, due, days) => {
    expect(invoiceTermsDays(dates(issue, due))).toBe(days);
  });

  it("has no answer without a due date or with one before the invoice", () => {
    expect(invoiceTermsDays(dates("2026-11-01", null))).toBeUndefined();
    expect(invoiceTermsDays(dates("2026-11-02", "2026-11-01"))).toBeUndefined();
  });
});

describe("exportTermsDays", () => {
  const invoice = dates("2026-11-01", "2026-12-01");

  it("uses the chosen days, else the invoice's own, else 14", () => {
    expect(exportTermsDays(invoice, 8)).toBe(8);
    expect(exportTermsDays(invoice, 0)).toBe(0);
    expect(exportTermsDays(invoice, undefined)).toBe(30);
    expect(exportTermsDays(dates("2026-11-01", null), undefined)).toBe(14);
  });
});
