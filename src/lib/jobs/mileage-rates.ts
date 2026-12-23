/**
 * Statens takst for skattefri kørselsgodtgørelse (bil/motorcykel, de første
 * 20.000 km om året), brugt som standard, når organisationen ikke selv har
 * sat en sats (Indstillinger → Virksomhed). Satsen gemmes på turen, når den
 * registreres, så et senere satsskift ikke ændrer gamle ture.
 *
 * Kilder:
 * - 2026: 3,94 kr./km, Skattestyrelsen, "Skema kørselsgodtgørelse 2026"
 *   (skat.dk/media/r0ne4sgm/skema_koerselsgodtgoerelses2026.pdf).
 * - 2027: 4,13 kr./km, Dansk Industri, "Satser for kilometerpenge og
 *   rejseudgifter 2027" (november 2026), efter Skatterådets fastsættelse.
 *
 * Satsen over 20.000 km (2026: 2,28; 2027: 2,44) bruges ikke automatisk:
 * grænsen gælder pr. medarbejder pr. år på tværs af arbejdsgivere, så den
 * vælger organisationen selv ved at ændre satsen.
 *
 * Tilføj næste års sats her, når Skatterådet har offentliggjort den. Findes
 * året ikke, bruges det seneste kendte år.
 */
export const STATE_MILEAGE_RATES: Readonly<Record<number, string>> = {
  2026: "3.94",
  2027: "4.13",
};

/** Statens takst for turens år (YYYY-MM-DD), eller seneste kendte år. */
export function stateMileageRate(date: string): string {
  const year = Number(date.slice(0, 4));
  if (STATE_MILEAGE_RATES[year]) return STATE_MILEAGE_RATES[year];
  const years = Object.keys(STATE_MILEAGE_RATES)
    .map(Number)
    .sort((a, b) => a - b);
  const earlier = years.filter((y) => y <= year);
  const pick = earlier.length > 0 ? earlier[earlier.length - 1] : years[0];
  return STATE_MILEAGE_RATES[pick];
}
