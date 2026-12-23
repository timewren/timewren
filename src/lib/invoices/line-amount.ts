import { lineMoney, roundMoney } from "@/lib/money";

export interface StoredLineAmount {
  quantity: string;
  unitPrice: string;
  amount: string;
}

/**
 * An invoice line's numbers as they are stored: quantity and unit price with
 * two decimals, and the amount calculated from exactly those. Amounts sent by
 * a client are never used, so a line always adds up on the invoice. Returns
 * null when quantity or unit price is not a number.
 */
export function storedLineAmount(line: {
  quantity?: unknown;
  unitPrice?: unknown;
}): StoredLineAmount | null {
  const quantity = parse(line.quantity ?? "1");
  const unitPrice = parse(line.unitPrice);
  if (quantity === null || unitPrice === null) return null;
  return {
    quantity: quantity.toFixed(2),
    unitPrice: unitPrice.toFixed(2),
    amount: lineMoney(quantity, unitPrice).toFixed(2),
  };
}

function parse(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? roundMoney(n) : null;
}
