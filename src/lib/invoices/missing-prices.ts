/**
 * An invoice whose price is missing on a line is not issued, sent or exported.
 *
 * Time without an hourly rate becomes a line of 0. That zero is automatic until
 * someone writes a price or confirms it, and it must stay recognizable on a
 * saved draft. `invoice_lines.price_state` keeps the difference:
 * - `missing`: the 0 came from an entry without a rate
 * - `confirmed`: someone confirmed the 0
 * - null: a price above 0, an agreed rate of 0, a line someone wrote, or a line
 *   from before the column, where the time entry's own rate decides
 */
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { st, tr } from "@/i18n/server-text";
import type { db as dbType } from "@/lib/db";
import { invoiceLines, invoices, timeEntries } from "@/lib/db/schema";
import { roundMoney, sumMoney } from "@/lib/format";
import {
  entryInvoiceLines,
  entryLineDescription,
  isEntryTotal,
} from "@/lib/invoicing/entry-lines";
import { withInvoiceHours } from "@/lib/invoicing/entry-rounding";
import { hasMissingRate } from "@/lib/invoicing/missing-rate";
import { type MissingPriceLine, priceMissingError } from "@/lib/trpc/app-code";
import { badRequest, Errors } from "@/lib/trpc/errors";
import { storedLineAmount } from "./line-amount";

export type { MissingPriceLine };

type Reader = Pick<typeof dbType, "query" | "select">;
type Tx = Parameters<Parameters<typeof dbType.transaction>[0]>[0];
type Entry = Parameters<typeof entryInvoiceLines>[0][number];

const MISSING = "missing";
const CONFIRMED = "confirmed";

function missingEntryLines(entries: Entry[]): MissingPriceLine[] {
  return entries
    .filter((entry) => hasMissingRate(entry) && Number(entry.hours) !== 0)
    .map((entry) => ({
      lineId: null,
      timeEntryId: entry.id,
      description: entryLineDescription(entry),
      quantity: Number(entry.hours).toFixed(2),
    }));
}

/**
 * The entries as they were added up to `amount`: with the hours the client is
 * billed, or as registered. Null when the amount is neither, so someone wrote
 * it, and it stands.
 */
function entriesBehindAmount<E extends Entry>(
  amount: number,
  ...versions: E[][]
): E[] | null {
  return (
    versions.find((entries) =>
      isEntryTotal(amount, entryInvoiceLines(entries)),
    ) ?? null
  );
}

/** The missing prices of an invoice that is about to be made from entries. */
export function missingPricesOfNewInvoice(
  amount: number,
  registered: Entry[],
  billed: Entry[],
): MissingPriceLine[] {
  return missingEntryLines(
    entriesBehindAmount(amount, billed, registered) ?? [],
  );
}

/** The entries an amount without lines was added up from; else none. */
async function entriesAddedUp(
  database: Reader,
  invoice: { amount: string; clientId: string },
  where: SQL,
) {
  const registered = await database.query.timeEntries.findMany({
    where,
    columns: {
      id: true,
      date: true,
      hours: true,
      billableRate: true,
      description: true,
    },
    with: { project: { columns: { name: true } } },
    orderBy: [asc(timeEntries.date), asc(timeEntries.createdAt)],
  });
  if (!registered.some(hasMissingRate)) return [];
  const client = await database.query.clients.findFirst({
    where: (row, { eq: is }) => is(row.id, invoice.clientId),
    columns: { roundInvoiceHours: true },
  });
  const billed = await withInvoiceHours(
    database,
    { roundInvoiceHours: client?.roundInvoiceHours ?? false },
    registered,
  );
  return entriesBehindAmount(Number(invoice.amount), billed, registered) ?? [];
}

const entriesOfDraftWithoutLines = (
  database: Reader,
  invoice: { id: string; amount: string; clientId: string },
) => entriesAddedUp(database, invoice, eq(timeEntries.invoiceId, invoice.id));

/** The same for entries that are not on an invoice yet (import). */
export async function missingPricesOfEntries(
  database: Reader,
  invoice: { amount: string; clientId: string },
  entryIds: string[],
): Promise<MissingPriceLine[]> {
  if (entryIds.length === 0) return [];
  return missingEntryLines(
    await entriesAddedUp(database, invoice, inArray(timeEntries.id, entryIds)),
  );
}

/** What a caller has loaded of the invoice, and is about to send. */
interface LoadedInvoice {
  lines: Pick<
    typeof invoiceLines.$inferSelect,
    | "id"
    | "timeEntryId"
    | "description"
    | "quantity"
    | "unitPrice"
    | "priceState"
  >[];
  timeEntries: Entry[];
}

/** `entryRate` is the rate of the line's time entry; undefined without one. */
const lacksPrice = (
  line: LoadedInvoice["lines"][number],
  entryRate: string | null | undefined,
) =>
  Number(line.unitPrice) === 0 &&
  Number(line.quantity) !== 0 &&
  (line.priceState === MISSING ||
    (line.priceState === null &&
      line.timeEntryId !== null &&
      entryRate === null));

const toMissingLine = (
  line: LoadedInvoice["lines"][number],
): MissingPriceLine => ({
  lineId: line.id,
  timeEntryId: line.timeEntryId,
  description: line.description,
  quantity: line.quantity,
});

/**
 * The lines of a saved invoice that still need a price or a confirmed 0. An
 * issued invoice without lines is from before invoices had them and cannot be
 * changed, so it has none.
 *
 * `loaded`: the copy that is about to leave TimeTrack. A price saved since it
 * was read is not on it, so its own lines count too.
 */
export async function loadMissingPriceLines(
  database: Reader,
  invoiceId: string,
  loaded?: LoadedInvoice,
): Promise<MissingPriceLine[]> {
  const invoice = await database.query.invoices.findFirst({
    where: eq(invoices.id, invoiceId),
    columns: {
      id: true,
      kind: true,
      status: true,
      amount: true,
      clientId: true,
    },
  });
  if (invoice?.kind !== "invoice") return [];
  const lines = await database
    .select({
      id: invoiceLines.id,
      timeEntryId: invoiceLines.timeEntryId,
      description: invoiceLines.description,
      quantity: invoiceLines.quantity,
      unitPrice: invoiceLines.unitPrice,
      priceState: invoiceLines.priceState,
      entryRate: timeEntries.billableRate,
    })
    .from(invoiceLines)
    .leftJoin(timeEntries, eq(timeEntries.id, invoiceLines.timeEntryId))
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.sortOrder), asc(invoiceLines.createdAt));
  const saved =
    lines.length > 0
      ? lines
          .filter((line) => lacksPrice(line, line.entryRate))
          .map(toMissingLine)
      : invoice.status === "draft"
        ? missingEntryLines(await entriesOfDraftWithoutLines(database, invoice))
        : [];
  if (saved.length > 0 || !loaded) return saved;
  if (loaded.lines.length === 0) {
    return lines.length > 0 ? missingEntryLines(loaded.timeEntries) : [];
  }
  const rates = new Map(loaded.timeEntries.map((e) => [e.id, e.billableRate]));
  return loaded.lines
    .filter((line) => lacksPrice(line, rates.get(line.timeEntryId ?? "")))
    .map(toMissingLine);
}

/**
 * A draft that lacks a price has too low an amount, so the client does not see
 * it in the portal until the price is set or the 0 is confirmed.
 */
export async function isDraftWithoutPrice(
  database: Reader,
  invoice: { id: string; status: string | null },
  loaded?: LoadedInvoice,
): Promise<boolean> {
  return (
    invoice.status === "draft" &&
    (await loadMissingPriceLines(database, invoice.id, loaded)).length > 0
  );
}

/** The hours on the lines, for the notices that show one number. */
export function sumMissingHours(lines: MissingPriceLine[]): number {
  return roundMoney(
    lines.reduce((sum, line) => sum + Number(line.quantity), 0),
  );
}

/** Refuses with the affected lines. The code is the same on every path. */
export async function refuseMissingPrices(lines: MissingPriceLine[]) {
  if (lines.length === 0) return;
  throw priceMissingError(await missingPriceMessage(lines), lines);
}

/** The refusal's text, for the routes that do not answer with a TRPCError. */
export function missingPriceMessage(
  lines: MissingPriceLine[],
  locale?: string,
): Promise<string> {
  const shown = lines.slice(0, 3).map((line) => `"${line.description}"`);
  const more = lines.length > 3 ? ` (+${lines.length - 3})` : "";
  return tr(
    "serverErrors",
    "invoices.priceMissing",
    { lines: shown.join(", ") + more },
    locale,
  );
}

/**
 * Called on every way out of TimeTrack before a number, a mail, a PDF, a
 * webhook or a call to an accounting system.
 */
export async function assertPricesSet(
  database: Reader,
  invoiceId: string,
  loaded?: LoadedInvoice,
) {
  await refuseMissingPrices(
    await loadMissingPriceLines(database, invoiceId, loaded),
  );
}

/**
 * Keeps `price_state` in step with the lines. Called after every change of an
 * invoice's lines, in the same transaction. A price above 0 settles the line,
 * and an untouched 0 from an entry without a rate is marked as missing. Saving
 * a 0 again confirms nothing, since older apps send every line back as it was.
 */
export async function markMissingPrices(
  tx: Pick<Tx, "update">,
  invoiceId: string,
) {
  await tx
    .update(invoiceLines)
    .set({ priceState: null })
    .where(
      and(
        eq(invoiceLines.invoiceId, invoiceId),
        isNotNull(invoiceLines.priceState),
        ne(invoiceLines.unitPrice, "0"),
      ),
    );
  await tx
    .update(invoiceLines)
    .set({ priceState: MISSING })
    .where(
      and(
        eq(invoiceLines.invoiceId, invoiceId),
        isNull(invoiceLines.priceState),
        eq(invoiceLines.unitPrice, "0"),
        sql`EXISTS (SELECT 1 FROM time_entries te WHERE te.id = ${invoiceLines.timeEntryId} AND te.billable_rate IS NULL)`,
      ),
    );
}

export interface PriceAnswer {
  lineId?: string;
  timeEntryId?: string;
  /** A price above 0. Only on a draft. */
  unitPrice?: string;
  /** The line is meant to cost 0. Also on an issued invoice, which it does not change. */
  confirmZero?: true;
}

/**
 * Saves the prices, or that a line is meant to cost 0. The caller has checked
 * access to the invoice. All answers are saved, or none.
 */
export async function setMissingPrices(
  tx: Tx,
  invoiceId: string,
  answers: PriceAnswer[],
) {
  const [invoice] = await tx
    .select()
    .from(invoices)
    .where(eq(invoices.id, invoiceId))
    .for("update");
  if (!invoice || invoice.status === "deleted") throw Errors.invoiceNotFound();
  const isDraft = invoice.status === "draft";
  if (!isDraft && answers.some((answer) => answer.unitPrice !== undefined)) {
    throw badRequest(await tr("serverErrors", "invoices.draftOnlyEditLines"));
  }

  const hasLine = await tx.query.invoiceLines.findFirst({
    where: eq(invoiceLines.invoiceId, invoiceId),
    columns: { id: true },
  });
  if (!hasLine && isDraft) {
    // The answers need lines to be saved on. They add up to the same amount.
    const entries = await entriesOfDraftWithoutLines(tx, invoice);
    if (entries.length > 0) {
      await tx
        .insert(invoiceLines)
        .values(entryInvoiceLines(entries).map((l) => ({ ...l, invoiceId })));
      await markMissingPrices(tx, invoiceId);
    }
  }

  const missing = await loadMissingPriceLines(tx, invoiceId);
  const lines = await tx.query.invoiceLines.findMany({
    where: eq(invoiceLines.invoiceId, invoiceId),
  });
  for (const answer of answers) {
    const line = lines.find((l) =>
      answer.lineId
        ? l.id === answer.lineId
        : l.timeEntryId === answer.timeEntryId,
    );
    if (!line) {
      throw badRequest(await tr("serverErrors", "invoices.lineNotFound"));
    }
    const priced = answer.confirmZero
      ? null
      : storedLineAmount({
          quantity: line.quantity,
          unitPrice: answer.unitPrice,
        });
    // A price that cannot be read is never taken for a confirmed 0.
    if (!answer.confirmZero && !(Number(priced?.unitPrice) > 0)) {
      throw badRequest(st("zod.priceOrConfirmZero"));
    }
    if (!missing.some((l) => l.lineId === line.id)) {
      // Sent twice, or answered elsewhere meanwhile
      const same = priced
        ? Number(priced.unitPrice) === Number(line.unitPrice)
        : Number(line.unitPrice) === 0;
      if (same) continue;
      throw badRequest(await tr("serverErrors", "invoices.priceAlreadySet"));
    }
    await tx
      .update(invoiceLines)
      .set(priced ? { ...priced, priceState: null } : { priceState: CONFIRMED })
      .where(eq(invoiceLines.id, line.id));
  }

  let { amount } = invoice;
  if (isDraft) {
    const saved = await tx.query.invoiceLines.findMany({
      where: eq(invoiceLines.invoiceId, invoiceId),
      columns: { amount: true },
    });
    // A draft whose amount someone wrote has no lines, and keeps it.
    if (saved.length > 0) {
      amount = sumMoney(saved.map((l) => l.amount)).toFixed(2);
      await tx
        .update(invoices)
        .set({ amount, updatedAt: new Date() })
        .where(eq(invoices.id, invoiceId));
    }
  }
  return {
    lines: await loadMissingPriceLines(tx, invoiceId),
    amount,
    invoiceDueDate: invoice.dueDate,
  };
}
