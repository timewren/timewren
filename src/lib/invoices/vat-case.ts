/**
 * Which VAT situation an invoice is in, as the accounting systems and the
 * Danish VAT return tell them apart (docs/integrations/accounting-vat.md).
 * `invoices.vat_treatment` only says "reverse charge" or "export"; the VAT
 * return needs to know whether an EU sale is goods or services (box B) and
 * whether reverse charge is Danish (box C).
 *
 * Client-safe: no DB imports.
 */
import { countryToIso } from "@/lib/einvoice/country";
import { parseVatTreatment, type VatTreatment } from "@/lib/einvoice/model";
import {
  isEuMemberState,
  isEuVatFormat,
  normalizeVatNumber,
} from "@/lib/org/region";

/** The situations that always bill 0 % VAT. */
export const ZERO_VAT_CASES = [
  "eu_services",
  "eu_goods",
  "domestic_reverse_charge",
  "export_services",
  "export_goods",
  "zero_rate",
  "not_registered",
] as const;
export type ZeroVatCase = (typeof ZERO_VAT_CASES)[number];

/** "rate_12": a VAT registered seller with another rate than 0 or 25 %. */
export type VatCase = ZeroVatCase | `rate_${number}`;

export const VAT_CASE_PATTERN = new RegExp(
  `^(${ZERO_VAT_CASES.join("|")}|rate_\\d{1,2}(\\.\\d{1,2})?)$`,
);

export function isVatCase(value: string): value is VatCase {
  return VAT_CASE_PATTERN.test(value);
}

/** The VAT rate in percent that a situation bills. */
export function vatCaseRate(vatCase: VatCase): number {
  return vatCase.startsWith("rate_") ? Number(vatCase.slice(5)) : 0;
}

export const SUPPLY_TYPES = ["services", "goods"] as const;
export type SupplyType = (typeof SUPPLY_TYPES)[number];

export function parseSupplyType(
  value: string | null | undefined,
): SupplyType | null {
  return value === "services" || value === "goods" ? value : null;
}

/** The invoice cannot be placed until the user has corrected or answered. */
export type VatCaseProblem =
  | "supplyTypeNeeded"
  | "countryMissing"
  | "vatNumberMissing"
  | "exportInsideEu"
  | "exportInDenmark";

export type VatCaseResult =
  /** Ordinary Danish 25 % VAT: sent as it always was. */
  | { kind: "ordinary" }
  | { kind: "special"; vatCase: VatCase }
  | { kind: "problem"; problem: VatCaseProblem };

export interface VatCaseInput {
  /** What the PDF shows (invoicePdfTotals). */
  totals: { showVat: boolean; vatRate: number };
  vatTreatment: string | null;
  isCreditNote: boolean;
  supplyType: SupplyType | null;
  client: { country: string | null; cvrNumber: string | null };
}

export function resolveVatCase(input: VatCaseInput): VatCaseResult {
  const { totals, client, supplyType } = input;
  if (!totals.showVat) return { kind: "special", vatCase: "not_registered" };

  const treatment: VatTreatment = parseVatTreatment(input.vatTreatment);
  if (treatment === "standard") {
    if (totals.vatRate === 25) return { kind: "ordinary" };
    if (totals.vatRate === 0) return { kind: "special", vatCase: "zero_rate" };
    return { kind: "special", vatCase: `rate_${totals.vatRate}` };
  }

  const country = countryToIso(client.country);
  if (!country) return { kind: "problem", problem: "countryMissing" };
  const inEu = isEuMemberState(country);

  if (treatment === "reverse_charge") {
    if (country === "DK") {
      return { kind: "special", vatCase: "domestic_reverse_charge" };
    }
  } else if (!input.isCreditNote) {
    // An issued invoice keeps its treatment, so the client is corrected or
    // the invoice credited. The credit note itself must still get through.
    if (country === "DK") {
      return { kind: "problem", problem: "exportInDenmark" };
    }
    if (inEu) return { kind: "problem", problem: "exportInsideEu" };
  }

  if (!supplyType) return { kind: "problem", problem: "supplyTypeNeeded" };
  // Reverse charge to a business outside the EU is box C, like an export.
  if (treatment === "export" || !inEu) {
    return { kind: "special", vatCase: `export_${supplyType}` };
  }
  // The EU sales list is reported per VAT number of the client's country.
  const prefix = splitVatNumber(client.cvrNumber)?.country;
  if (prefix !== (country === "GR" ? "EL" : country)) {
    return { kind: "problem", problem: "vatNumberMissing" };
  }
  return { kind: "special", vatCase: `eu_${supplyType}` };
}

interface SupplyLine {
  timeEntryId?: string | null;
  lineKind?: string | null;
}

/**
 * Time and driving are services. Any other line (a fixed price, a material,
 * a free text) does not say, so the user is asked.
 */
export function inferSupplyType(invoice: {
  lines: SupplyLine[];
  timeEntries?: unknown[];
}): SupplyType | null {
  if (invoice.lines.length === 0) {
    return invoice.timeEntries?.length ? "services" : null;
  }
  return invoice.lines.every(
    (line) =>
      !!line.timeEntryId ||
      line.lineKind === "time" ||
      line.lineKind === "mileage",
  )
    ? "services"
    : null;
}

/** Whether two systems have the same EU number, with or without its country. */
export function isSameVatNumber(
  theirs: string | null | undefined,
  ours: string | null | undefined,
): boolean {
  const wanted = splitVatNumber(ours);
  const found = normalizeVatNumber(theirs ?? "");
  return (
    !!wanted &&
    [wanted.number, `${wanted.country}${wanted.number}`].includes(found)
  );
}

/** "DE 123.456.789" -> { country: "DE", number: "123456789" } */
export function splitVatNumber(value: string | null | undefined) {
  const normalized = normalizeVatNumber(value ?? "");
  return isEuVatFormat(normalized)
    ? { country: normalized.slice(0, 2), number: normalized.slice(2) }
    : null;
}
