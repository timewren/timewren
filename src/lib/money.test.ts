import { describe, expect, it } from "vitest";
import { round2 } from "@/lib/einvoice/model";
import { roundMoney as formatRoundMoney, sumMoney } from "@/lib/format";
import { buildInvoicePreview } from "@/lib/invoicing/invoice-preview";
import { unbilledEntryValue } from "@/lib/invoicing/unbilled";
import { lineMoney, roundMoney } from "@/lib/money";
import { lineAmount } from "@/lib/recurring-invoices/schedule";

describe("money rounding", () => {
  it("rounds half an øre up, also when the float product is below it", () => {
    expect(lineMoney(0.01, 14.5)).toBe(0.15);
    expect(lineMoney(0.01, 1.5)).toBe(0.02);
  });

  it("is the same rule everywhere a line amount is calculated", () => {
    expect(formatRoundMoney(0.01 * 14.5)).toBe(0.15);
    expect(round2(0.01 * 14.5)).toBe(0.15);
    expect(lineAmount({ quantity: "0.01", unitPrice: "14.50" })).toBe(0.15);
    expect(unbilledEntryValue({ hours: "0.01", billableRate: "14.50" })).toBe(
      0.15,
    );
    const preview = buildInvoicePreview([
      {
        id: "a",
        hours: "0.01",
        billableRate: "14.50",
        projectId: null,
        projectName: null,
        date: "2026-12-01",
      },
    ]);
    expect(preview.totalAmount).toBe(0.15);
  });

  it("rounds a credit note like the invoice it credits", () => {
    expect(roundMoney(-0.145)).toBe(-0.15);
    expect(Object.is(roundMoney(-0.001), 0)).toBe(true);
  });

  it("matches exact integer arithmetic for hours × rate", () => {
    // Hours 0.01 to 12.00, rates 1 to 2,000 in steps of 0.25.
    let wrong = 0;
    for (let h = 1; h <= 1200; h++) {
      for (let r = 100; r <= 200_000; r += 25) {
        const exact = Math.floor((h * r + 50) / 100);
        if (Math.round(lineMoney(h / 100, r / 100) * 100) !== exact) wrong++;
      }
    }
    expect(wrong).toBe(0);
  }, 60_000);

  it("rounds per line before summing", () => {
    const line = lineMoney(0.33, 100.5);
    expect(line).toBe(33.17);
    expect(sumMoney(Array(30).fill(line))).toBe(995.1);
  });
});
