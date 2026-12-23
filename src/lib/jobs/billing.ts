/**
 * Fakturakladde for en sag (håndværk): "tid og materialer" samler tid,
 * materialer og kørsel i én kladde; "fast pris" fakturerer projektets
 * fixedPrice eller et a conto-beløb. Linjebyggeren er ren (ingen database),
 * så beløbene kan enhedstestes; routeren (jobs.ts) henter rækkerne og
 * skriver kladden.
 */

import { and, eq, inArray } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import {
  jobTimesheets,
  mileageEntries,
  projectExpenses,
} from "@/lib/db/schema";
import { roundMoney } from "@/lib/format";
import { mileageAmount, parseAmount } from "./calc";

export type JobInvoiceMode = "time_and_materials" | "fixed_price";

export type JobLineKind =
  | "time"
  | "material"
  | "mileage"
  | "fixed_price"
  | "on_account";

export interface JobInvoiceLine {
  lineKind: JobLineKind;
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  timeEntryId: string | null;
  expenseId: string | null;
  mileageEntryId: string | null;
  sortOrder: number;
}

export interface JobInvoiceSource {
  entries: Array<{
    id: string;
    date: string;
    description: string | null;
    hours: number | string;
    rate: number | string | null;
  }>;
  expenses: Array<{
    id: string;
    date: string;
    description: string;
    quantity: number | string;
    unit: string | null;
    unitPrice: number | string;
  }>;
  mileage: Array<{
    id: string;
    date: string;
    km: number | string;
    ratePerKm: number | string | null;
    purpose: string | null;
  }>;
}

export interface JobInvoiceTexts {
  time: (e: { date: string; description: string | null }) => string;
  material: (e: {
    date: string;
    description: string;
    unit: string | null;
  }) => string;
  mileage: (e: { date: string; km: number; purpose: string | null }) => string;
  fixedPrice: () => string;
  onAccount: () => string;
  /** Slutafregning af fast pris efter a conto: restbeløbet. */
  fixedPriceRemainder: () => string;
}

export interface JobInvoiceOptions {
  mode: JobInvoiceMode;
  /** Organisationens nuværende sats, når turen ikke har sin egen. */
  fallbackRatePerKm: number | string | null;
  /** Fast pris: projektets fixedPrice. */
  fixedPrice?: number | string | null;
  /** Fast pris: a conto-beløb i stedet for hele prisen. */
  onAccountAmount?: number | string | null;
  /**
   * Fast pris: allerede faktureret på sagen (fast pris- og a conto-linjer på
   * ikke-slettede fakturaer, netto efter kreditnotaer). Slutafregningen
   * fakturerer kun resten, og a conto kan ikke overstige resten.
   */
  fixedPriceInvoiced?: number;
  /** Fast pris: tag fakturerbare materialer og kørsel med som ekstra. */
  includeExtras?: boolean;
}

export interface JobInvoiceResult {
  lines: JobInvoiceLine[];
  total: number;
  /** Ture uden sats (hverken på turen eller i organisationen). */
  skippedMileageIds: string[];
  /**
   * Fast pris: rest efter tidligere fakturering (null uden fast pris). Et
   * a conto-beløb over resten giver `onAccountExceedsRemaining`.
   */
  fixedPriceRemaining: number | null;
  onAccountExceedsRemaining: boolean;
}

const money = (n: number) => roundMoney(n).toFixed(2);

export function buildJobInvoiceLines(
  source: JobInvoiceSource,
  texts: JobInvoiceTexts,
  options: JobInvoiceOptions,
): JobInvoiceResult {
  const lines: JobInvoiceLine[] = [];
  const skippedMileageIds: string[] = [];
  const push = (line: Omit<JobInvoiceLine, "sortOrder">) =>
    lines.push({ ...line, sortOrder: lines.length });
  const base = { timeEntryId: null, expenseId: null, mileageEntryId: null };

  const fixed = parseAmount(options.fixedPrice);
  const fixedPriceRemaining =
    fixed > 0
      ? Math.max(0, roundMoney(fixed - (options.fixedPriceInvoiced ?? 0)))
      : null;
  let onAccountExceedsRemaining = false;

  if (options.mode === "fixed_price") {
    const onAccount = parseAmount(options.onAccountAmount);
    const invoicedBefore = roundMoney(options.fixedPriceInvoiced ?? 0);
    if (onAccount > 0) {
      onAccountExceedsRemaining =
        fixedPriceRemaining !== null && onAccount > fixedPriceRemaining;
    }
    if (onAccount > 0 && !onAccountExceedsRemaining) {
      push({
        ...base,
        lineKind: "on_account",
        description: texts.onAccount(),
        quantity: "1.00",
        unitPrice: money(onAccount),
        amount: money(onAccount),
      });
    } else if (onAccount <= 0 && fixedPriceRemaining) {
      // Slutafregning: hele prisen, eller resten efter a conto-fakturaer.
      // Er alt faktureret, bliver der ingen linje (og intet at fakturere).
      push({
        ...base,
        lineKind: "fixed_price",
        description:
          invoicedBefore > 0 ? texts.fixedPriceRemainder() : texts.fixedPrice(),
        quantity: "1.00",
        unitPrice: money(fixedPriceRemaining),
        amount: money(fixedPriceRemaining),
      });
    }
  } else {
    const entries = [...source.entries].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    for (const entry of entries) {
      const hours = parseAmount(entry.hours);
      const rate = parseAmount(entry.rate);
      push({
        ...base,
        timeEntryId: entry.id,
        lineKind: "time",
        description: texts.time(entry),
        quantity: hours.toFixed(2),
        unitPrice: money(rate),
        amount: money(hours * rate),
      });
    }
  }

  const withExtras =
    options.mode === "time_and_materials" || options.includeExtras === true;
  if (withExtras) {
    const expenses = [...source.expenses].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    for (const expense of expenses) {
      const qty = parseAmount(expense.quantity);
      const price = parseAmount(expense.unitPrice);
      push({
        ...base,
        expenseId: expense.id,
        lineKind: "material",
        description: texts.material(expense),
        quantity: qty.toFixed(2),
        unitPrice: money(price),
        amount: money(qty * price),
      });
    }
    const trips = [...source.mileage].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    for (const trip of trips) {
      const rate =
        trip.ratePerKm !== null && trip.ratePerKm !== ""
          ? parseAmount(trip.ratePerKm)
          : parseAmount(options.fallbackRatePerKm);
      if (rate <= 0) {
        skippedMileageIds.push(trip.id);
        continue;
      }
      const km = parseAmount(trip.km);
      push({
        ...base,
        mileageEntryId: trip.id,
        lineKind: "mileage",
        description: texts.mileage({
          date: trip.date,
          km,
          purpose: trip.purpose,
        }),
        quantity: km.toFixed(2),
        unitPrice: money(rate),
        amount: money(mileageAmount(km, rate)),
      });
    }
  }

  const total = roundMoney(
    lines.reduce((sum, line) => sum + parseAmount(line.amount), 0),
  );
  return {
    lines,
    total,
    skippedMileageIds,
    fixedPriceRemaining,
    onAccountExceedsRemaining,
  };
}

type Tx = Parameters<Parameters<typeof dbType.transaction>[0]>[0];

/**
 * Frigiv materialer og kørsel fra fakturalinjer, der fjernes fra en kladde
 * (deleteLine, saveLines) eller hvis kladde slettes, så de kan faktureres
 * igen. Samme invariant som tidsposterne: faktureret ⟺ har en linje.
 */
export async function releaseJobItems(
  tx: Tx | typeof dbType,
  lines: Array<{ expenseId: string | null; mileageEntryId: string | null }>,
): Promise<void> {
  const expenseIds = lines
    .map((l) => l.expenseId)
    .filter((id): id is string => Boolean(id));
  const mileageIds = lines
    .map((l) => l.mileageEntryId)
    .filter((id): id is string => Boolean(id));
  if (expenseIds.length > 0) {
    await tx
      .update(projectExpenses)
      .set({ invoiceId: null, invoicedAt: null, updatedAt: new Date() })
      .where(and(inArray(projectExpenses.id, expenseIds)));
  }
  if (mileageIds.length > 0) {
    await tx
      .update(mileageEntries)
      .set({ invoiceId: null, invoicedAt: null, updatedAt: new Date() })
      .where(and(inArray(mileageEntries.id, mileageIds)));
  }
}

/**
 * Frigiv alt, en kladde, der slettes, har lagt beslag på: materialer, ture og
 * underskrevne timesedler, så kundens godkendelse følger med igen, når
 * kladden laves på ny.
 */
export async function releaseJobItemsForInvoice(
  tx: Tx | typeof dbType,
  invoiceId: string,
): Promise<void> {
  const now = new Date();
  await tx
    .update(projectExpenses)
    .set({ invoiceId: null, invoicedAt: null, updatedAt: now })
    .where(eq(projectExpenses.invoiceId, invoiceId));
  await tx
    .update(mileageEntries)
    .set({ invoiceId: null, invoicedAt: null, updatedAt: now })
    .where(eq(mileageEntries.invoiceId, invoiceId));
  await tx
    .update(jobTimesheets)
    .set({ invoiceId: null, updatedAt: now })
    .where(eq(jobTimesheets.invoiceId, invoiceId));
}
