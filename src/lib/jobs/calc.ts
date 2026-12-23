/**
 * Beregninger for materialer og kørsel på en sag (håndværk). Rene funktioner
 * uden database, så web, API og (senere) mobilapps regner ens.
 *
 * Alle beløb er ekskl. moms og afrundes til hele øre. Tal kommer ofte som
 * decimal-strenge fra databasen; parseAmount tåler begge dele.
 */

import { roundMoney } from "@/lib/format";

export function parseAmount(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = typeof value === "string" ? Number.parseFloat(value) : value;
  return Number.isFinite(n) ? n : 0;
}

/**
 * Tal tastet af en bruger (web) eller sendt fra appen. Hele strengen skal være
 * et tal: "1.234,56" og "1234,56" er 1234,56, "12.5" er 12,5, mens "12abc",
 * "1,2,3" og "" giver null. Med komma er punktummer tusindtalsskilletegn;
 * uden komma er ét punktum decimaltegnet (som appen og engelsk tastatur).
 * Samme fortolkning bruges i formularen og i API'et (jobs.ts).
 */
export function parseDecimalInput(value: number | string): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  let s = value.trim().replace(/[\s ]/g, "");
  if (s === "") return null;
  if (s.includes(",")) {
    // Dansk: punktum som tusindtal i grupper af tre, ét komma som decimal
    if (!/^-?\d{1,3}(\.\d{3})*(,\d+)?$/.test(s) && !/^-?\d+(,\d+)?$/.test(s)) {
      return null;
    }
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (!/^-?\d+(\.\d+)?$/.test(s)) {
    return null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Kostpris ekskl. moms; kvitteringer tastes ofte inkl. moms. */
export function unitCostExVat(
  unitCost: number,
  costIncludesVat: boolean,
  vatRatePercent: number,
): number {
  return costIncludesVat
    ? exVatFromInclVat(unitCost, vatRatePercent)
    : roundMoney(unitCost);
}

/**
 * Salgspris pr. enhed. En eksplicit salgspris vinder; ellers kostpris plus
 * avance i procent (0 % = videresalg til kostpris). Negativ avance er tilladt
 * (rabat), men prisen bliver aldrig negativ.
 */
export function expenseUnitPrice(input: {
  unitCost: number | string;
  markupPercent?: number | string | null;
  unitPrice?: number | string | null;
}): number {
  if (
    input.unitPrice !== undefined &&
    input.unitPrice !== null &&
    input.unitPrice !== ""
  ) {
    return Math.max(0, roundMoney(parseAmount(input.unitPrice)));
  }
  const cost = parseAmount(input.unitCost);
  const markup = parseAmount(input.markupPercent);
  return Math.max(0, roundMoney(cost * (1 + markup / 100)));
}

/** Avance i procent ud fra kost- og salgspris (null når kostprisen er 0). */
export function markupFromPrices(
  unitCost: number | string,
  unitPrice: number | string,
): number | null {
  const cost = parseAmount(unitCost);
  if (cost <= 0) return null;
  return Math.round(((parseAmount(unitPrice) - cost) / cost) * 10000) / 100;
}

export interface ExpenseTotals {
  /** Kostpris i alt ekskl. moms (antal × kostpris). */
  cost: number;
  /** Salgspris i alt ekskl. moms (antal × salgspris). */
  sale: number;
  /** Dækningsbidrag (salg − kost). */
  margin: number;
  /** Købsmoms på bilaget (kost × momssats). */
  inputVat: number;
}

export function expenseTotals(input: {
  quantity: number | string;
  unitCost: number | string;
  unitPrice: number | string;
  vatRate?: number | string | null;
}): ExpenseTotals {
  const qty = parseAmount(input.quantity);
  const cost = roundMoney(qty * parseAmount(input.unitCost));
  const sale = roundMoney(qty * parseAmount(input.unitPrice));
  const vatRate = parseAmount(input.vatRate ?? 25);
  return {
    cost,
    sale,
    margin: roundMoney(sale - cost),
    inputVat: roundMoney((cost * vatRate) / 100),
  };
}

/** Moms af et beløb ekskl. moms. */
export function vatOf(amountExVat: number, vatRatePercent: number): number {
  return roundMoney((amountExVat * vatRatePercent) / 100);
}

/** Beløb ekskl. moms ud fra et beløb inkl. moms (kvitteringer viser inkl.). */
export function exVatFromInclVat(
  amountInclVat: number,
  vatRatePercent: number,
): number {
  return roundMoney(amountInclVat / (1 + vatRatePercent / 100));
}

/** Kørsel: km × sats, afrundet til øre. Uden sats er beløbet 0. */
export function mileageAmount(
  km: number | string,
  ratePerKm: number | string | null | undefined,
): number {
  return roundMoney(parseAmount(km) * parseAmount(ratePerKm));
}

/** Sum af km for en liste ture, afrundet til én decimal som kolonnen. */
export function sumKm(entries: Array<{ km: number | string }>): number {
  const total = entries.reduce((sum, e) => sum + parseAmount(e.km), 0);
  return Math.round(total * 10) / 10;
}

/** Google Maps-søgelink til en adresse (åbner kortappen på telefonen). */
export function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.trim())}`;
}
