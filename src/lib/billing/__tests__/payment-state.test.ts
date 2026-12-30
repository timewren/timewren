import { beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alunta", () => ({ alunta: { invoices: { list } } }));

import { loadPaymentState } from "../payment-state";

const NOW = new Date("2026-06-15T10:00:00Z");
const FAILED = new Date("2026-06-14T10:00:00Z");

const line = {
  subscription_uuid: "sub-1",
  period_start: "2026-06-14T00:00:00Z",
  period_end: "2026-07-13T00:00:00Z",
  is_proration: false,
};
const paid = {
  status: "paid",
  outstanding: 0,
  paid_at: "2026-06-14T12:00:00Z",
  invoice_lines: [line],
};
const overdue = {
  status: "overdue",
  outstanding: 9900,
  due_date: "2026-06-14",
  paid_at: null,
  invoice_lines: [line],
};
const issued = { ...overdue, status: "issued" };

describe("loadPaymentState", () => {
  beforeEach(() => {
    list.mockReset();
  });
  const stateOf = (...invoices: object[]) => {
    list.mockResolvedValue({ data: invoices });
    return loadPaymentState("cust-1", "sub-1", FAILED, NOW);
  };

  it.each([
    ["forfalden", [overdue]],
    ["forfalden, og en anden er betalt", [paid, overdue]],
  ])("skylder: %s", async (_n, invoices) => {
    expect(await stateOf(...invoices)).toBe("owed");
  });

  it.each([
    ["den nuværende periode", [paid]],
    [
      "og den forfaldne er annulleret",
      [paid, { ...overdue, is_cancelled: true }],
    ],
    [
      "og den forfaldne er krediteret",
      [paid, { ...overdue, status: "credited" }],
    ],
    [
      "og den forfaldne er for et andet abonnement",
      [
        paid,
        {
          ...overdue,
          invoice_lines: [{ ...line, subscription_uuid: "sub-2" }],
        },
      ],
    ],
  ])("betalt: %s", async (_n, invoices) => {
    expect(await stateOf(...invoices)).toBe("paid");
  });

  it.each([
    ["ingen fakturaer", []],
    ["betalt før fejlen", [{ ...paid, paid_at: "2026-06-14T09:00:00Z" }]],
    ["betalt uden dato", [{ ...paid, paid_at: null }]],
    ["betalt med en rest", [{ ...paid, outstanding: 100 }]],
    [
      "betalt for en tidligere periode",
      [
        {
          ...paid,
          invoice_lines: [{ ...line, period_end: "2026-06-14T00:00:00Z" }],
        },
      ],
    ],
    [
      "kun ekstra pladser er betalt",
      [{ ...paid, invoice_lines: [{ ...line, is_proration: true }] }],
    ],
    ["betalingen er på vej", [issued]],
    ["forfalder i dag", [{ ...issued, due_date: "2026-06-15" }]],
    ["delvist betalt", [{ ...issued, status: "partially_paid" }]],
    [
      "en anden er ikke forfalden",
      [paid, { ...issued, due_date: "2026-06-22" }],
    ],
    ["ukendt status", [paid, { ...overdue, status: "ny" }]],
  ])("uklart: %s", async (_n, invoices) => {
    expect(await stateOf(...invoices)).toBe("unclear");
  });

  it("uden kunde hos Alunta er det uklart", async () => {
    expect(await loadPaymentState(null, "sub-1", FAILED, NOW)).toBe("unclear");
    expect(list).not.toHaveBeenCalled();
  });

  it("en fejl hos Alunta er ikke et svar", async () => {
    list.mockRejectedValue(new Error("Alunta API 500"));
    await expect(
      loadPaymentState("cust-1", "sub-1", FAILED, NOW),
    ).rejects.toThrow("Alunta API 500");
  });
});
