import { afterEach, describe, expect, it, vi } from "vitest";
import { DineroIntegration } from "../dinero";

/**
 * Dinero's InvoiceReadModel: `Status` is Draft or Booked, and payment is only
 * in `PaymentStatus`. There is no remaining amount.
 */
function respondWith(invoice: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(invoice)),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("DineroIntegration.getInvoiceStatus", () => {
  const dinero = new DineroIntegration("token", "123");

  it.each([
    ["Draft", false],
    ["Booked", false],
    ["Overdue", false],
    ["Paid", true],
    ["Overpaid", true],
    ["OverPaid", true],
    ["SomethingNew", false],
    [undefined, false],
  ])("PaymentStatus %s gives isPaid %s", async (paymentStatus, isPaid) => {
    respondWith({
      Status: "Booked",
      PaymentStatus: paymentStatus,
      TotalInclVat: 6250,
      Currency: "DKK",
    });
    expect(await dinero.getInvoiceStatus("guid")).toMatchObject({
      status: "Booked",
      isPaid,
    });
  });

  it("reads camelCase fields too", async () => {
    respondWith({ status: "Booked", paymentStatus: "Paid" });
    expect((await dinero.getInvoiceStatus("guid")).isPaid).toBe(true);
  });
});
