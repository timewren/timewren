import { entryDateFromStr, toCopenhagenDateStr } from "@/lib/time/copenhagen";

/**
 * Faktura- og forfaldsdatoer gemmes uden klokkeslæt (UTC-midnat på den danske
 * dag). Ellers ligger en forfaldsdato samme dag før fakturadatoen, og det
 * afviser nogle databaser (check_invoice_dates).
 */
export function invoiceDate(value: string | Date): Date {
  return entryDateFromStr(toCopenhagenDateStr(new Date(value)));
}

/**
 * Datoerne på en kladde fra skrivebordsappen. Sender appen kun den ene, kan
 * den gemte anden (`stored`) have et klokkeslæt fra før; det fjernes også.
 * Sendes ingen af dem, røres intet, og andet end en dato lades stå.
 */
export function withInvoiceDates(
  data: Record<string, unknown>,
  stored: Record<string, unknown> = {},
): Record<string, unknown> {
  if (data.issueDate === undefined && data.dueDate === undefined) return data;
  const out = { ...data };
  for (const field of ["issueDate", "dueDate"]) {
    const value = data[field] === undefined ? stored[field] : data[field];
    if (!(value instanceof Date)) continue;
    const date = invoiceDate(value);
    // Et gemt felt, der allerede er en ren dato, skrives ikke igen
    if (data[field] !== undefined || date.getTime() !== value.getTime()) {
      out[field] = date;
    }
  }
  return out;
}
