/**
 * Round to 2 decimals: hours and days. Money uses `roundMoney` in
 * `lib/money.ts`, and `lib/prepaid/hours.ts` has its own rule for prepaid
 * balances.
 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
