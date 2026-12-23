/**
 * Money rounded to whole øre, half away from zero, so a credit note rounds
 * exactly like the invoice it credits. The one rounding rule for money:
 * invoice lines, PDF, e-invoice, previews, summaries and exports use it.
 *
 * Rounds the decimal value, not the binary one: 906.25 × 0.24 % is exactly
 * 2.175 kr., but the float product is 217.49999999999997 øre. Cutting the
 * øre figure to 15 significant digits first undoes that error (money
 * products here have at most a few decimals), so half an øre always
 * rounds up. Number.EPSILON is far too small for that at these sizes.
 */
export function roundMoney(amount: number): number {
  const ore = Number((Math.abs(amount) * 100).toPrecision(15));
  // + 0 turns -0 into 0.
  return (Math.sign(amount) * Math.round(ore)) / 100 + 0;
}

/**
 * Amount of one line: quantity × unit price in whole øre. Round per line and
 * then sum, so a summary equals the invoice it describes.
 */
export function lineMoney(quantity: number, unitPrice: number): number {
  return roundMoney(quantity * unitPrice);
}
