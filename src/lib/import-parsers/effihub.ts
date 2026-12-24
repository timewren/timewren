import {
  convertClipsToHours,
  convertConsumptionToHours,
  parseDanishDate,
  parseDanishNumber,
  parseEffihubCSV,
  sanitizeString,
} from "@/lib/csv-parser";
import { groupByClient, type ImportClient } from "@/lib/imports/client-groups";

type Row = Record<string, string>;
export type EffihubBillingFilter = "all" | "unbilled" | "billed";

/** Klippekort ID → what one clip is worth, for clip→hours conversion. */
export type EffihubPlanLookup = Map<
  string,
  { clipValue: number; clipUnit: string; name: string }
>;

export function effihubPlanLookup(prepaidPlans: Row[]): EffihubPlanLookup {
  const lookup: EffihubPlanLookup = new Map();
  for (const plan of prepaidPlans) {
    const effihubId = sanitizeString(plan["Klippekort ID"]);
    if (!effihubId) continue;
    lookup.set(effihubId, {
      clipValue: parseDanishNumber(plan["Klip værdi"]) || 1,
      clipUnit: sanitizeString(plan["Klip enhed"]) || "timer",
      name: sanitizeString(plan["Klippekort navn"]) || "",
    });
  }
  return lookup;
}

/** Map Faktureringsstatus → isBillable + isBilled */
function billingState(status: string) {
  switch (status.toLowerCase()) {
    case "faktureret":
    case "betalt":
      return { isBillable: true, isBilled: true };
    case "ikke fakturerbart":
    case "gratis":
      return { isBillable: false, isBilled: false };
    default:
      return { isBillable: true, isBilled: false };
  }
}

/**
 * Customer, hours, date and billing state of a row in tasks.csv. Null without
 * a customer or a date; `hours` 0 or `date` null means it cannot be imported.
 */
export function parseEffihubTimeRow(task: Row, plans: EffihubPlanLookup) {
  const customerName = sanitizeString(task.Kunde);
  const dateString = sanitizeString(task.Dato);
  if (!customerName || !dateString) return null;

  const timeString = sanitizeString(task.Forbrug);
  const klippekortId = sanitizeString(task["Klippekort ID"]);
  const unit = sanitizeString(task.Forbrugsenhed);
  const isClipBased =
    unit.toLowerCase().includes("klip") ||
    sanitizeString(task["Opgave type"]).toLowerCase() === "klippekort";
  let hours: number;
  if (isClipBased) {
    const clipCount = parseDanishNumber(timeString);
    const plan = klippekortId ? plans.get(klippekortId) : null;
    // Fallback: assume 1 klip = 1 hour
    hours = plan
      ? convertClipsToHours(clipCount, plan.clipValue, plan.clipUnit)
      : clipCount;
  } else {
    hours = convertConsumptionToHours(timeString, unit);
  }
  return {
    customerName,
    klippekortId,
    hours,
    date: parseDanishDate(dateString),
    ...billingState(sanitizeString(task.Faktureringsstatus)),
  };
}

export const matchesBillingFilter = (
  filter: EffihubBillingFilter,
  isBilled: boolean,
) => filter === "all" || (filter === "billed") === isBilled;

export function parseEffihubFiles(input: {
  customersCSV: string;
  tasksCSV: string;
  prepaidPlansCSV: string | null;
}) {
  const customers = parseEffihubCSV(input.customersCSV);
  const tasks = parseEffihubCSV(input.tasksCSV);
  const prepaidPlans = input.prepaidPlansCSV
    ? parseEffihubCSV(input.prepaidPlansCSV)
    : [];
  return {
    customers,
    tasks,
    prepaidPlans,
    planLookup: effihubPlanLookup(prepaidPlans),
  };
}

/** Clients named by time or prepaid rows but missing from the customer file. */
export function effihubOtherNames(
  files: ReturnType<typeof parseEffihubFiles>,
): string[] {
  const customers = new Set(
    files.customers.map((c) => sanitizeString(c.Kunde)),
  );
  const names = new Set([
    ...files.tasks.map(
      (row) => parseEffihubTimeRow(row, files.planLookup)?.customerName ?? "",
    ),
    ...files.prepaidPlans.map((row) => sanitizeString(row.Kunde)),
  ]);
  return [...names].filter((n) => n && !customers.has(n));
}

/**
 * The customers in customers.csv with the time and klippekort they own. A name
 * can have several rows; the first one that can be saved becomes the client.
 */
export function effihubClients(
  files: ReturnType<typeof parseEffihubFiles>,
  billingFilter: EffihubBillingFilter,
): Array<{ client: ImportClient; rows: Row[] }> {
  const entries = new Map<string, number>();
  for (const task of files.tasks) {
    const row = parseEffihubTimeRow(task, files.planLookup);
    if (!row?.hours || !row.date) continue;
    if (!matchesBillingFilter(billingFilter, row.isBilled)) continue;
    entries.set(row.customerName, (entries.get(row.customerName) ?? 0) + 1);
  }
  const cards = new Map<string, number>();
  for (const plan of files.prepaidPlans) {
    const name = sanitizeString(plan.Kunde);
    if (!sanitizeString(plan["Klippekort ID"])) continue;
    if (!name || !parseDanishNumber(plan.Klip)) continue;
    cards.set(name, (cards.get(name) ?? 0) + 1);
  }
  const customers = files.customers.filter(
    (c) => sanitizeString(c["Kunde ID"]) && sanitizeString(c.Kunde),
  );
  const nameOf = (c: Row) => sanitizeString(c.Kunde);
  const rowsOf = new Map<string, Row[]>();
  const clients = groupByClient(customers, nameOf, (rows) => {
    const name = nameOf(rows[0]);
    rowsOf.set(name, rows);
    return {
      timeEntries: entries.get(name) ?? 0,
      prepaidPackages: cards.get(name) ?? 0,
    };
  });
  return clients.map((client) => ({
    client,
    rows: rowsOf.get(client.name) ?? [],
  }));
}
