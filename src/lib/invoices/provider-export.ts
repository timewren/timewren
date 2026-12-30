/**
 * What the three accounting exports have in common beyond an ordinary 25 %
 * invoice: which VAT situation the invoice is in, where the user's own books
 * place it, what a credit note credits, and the check of the finished draft.
 * The provider specific calls stay in the integrations router.
 */
import { and, count, eq, inArray, or } from "drizzle-orm";
import { toIntlLocale } from "@/i18n/format-locale";
import { activeLocale, tr } from "@/i18n/server-text";
import type { db as dbType } from "@/lib/db";
import {
  type clients,
  integrationSyncLogs,
  type invoiceLines,
  invoices,
  timeEntries,
} from "@/lib/db/schema";
import { countryToIso } from "@/lib/einvoice/country";
import { round2 } from "@/lib/einvoice/model";
import { buildInvoicePdfProps } from "@/lib/invoice-pdf";
import { badRequest, notFound } from "@/lib/trpc/errors";
import { CREATE_OPERATION } from "./create-draft";
import { isDraftInvoiceNumber } from "./draft-number";
import { type InvoicePdfTotals, invoicePdfTotals } from "./pdf-totals";
import {
  type AmountDifference,
  amountDifferences,
  type CheckedAmounts,
  isRoundingDifference,
  type ReadInvoice,
  realDifferences,
  roundingLimit,
  toAmounts,
  withoutSign,
} from "./provider-check";
import {
  isDefiniteSendFailure,
  isProviderNotFound,
  type ProviderLogInvoice,
  providerInvoiceLogFilter,
  saveExportedDueDate,
} from "./provider-export-state";
import {
  type BookedLine,
  creditedPlaces,
  type ProviderLine,
} from "./provider-lines";
import {
  type AccountingProviderId,
  chooseVatOption,
  PROVIDER_NAMES,
  readVatChoices,
  type VatOption,
} from "./provider-vat";
import {
  inferSupplyType,
  parseSupplyType,
  resolveVatCase,
  type SupplyType,
  splitVatNumber,
  type VatCase,
  type VatCaseProblem,
} from "./vat-case";

type Database = typeof dbType;
type Scope = { userId: string; orgId: string | null };
type InvoiceRow = typeof invoices.$inferSelect;
type LineRow = typeof invoiceLines.$inferSelect;

/** What the user answered in the export dialog. */
export interface ExportAnswers {
  supplyType?: SupplyType;
  /** Export a credit note although its invoice is not in the system. */
  allowUnlinkedCreditNote?: boolean;
}

export interface ForeignClient {
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** The EU VAT number without its country prefix. */
  vatNumber: string | null;
}

type ClientPlace = Pick<typeof clients.$inferSelect, "country" | "cvrNumber">;

const withCountry = (client: ClientPlace): ForeignClient | null => {
  const country = countryToIso(client.country);
  return country
    ? { country, vatNumber: splitVatNumber(client.cvrNumber)?.number ?? null }
    : null;
};

/** Null for a client in Denmark, or whose country is missing or unknown. */
export function foreignClient(client: ClientPlace): ForeignClient | null {
  const place = withCountry(client);
  return place?.country === "DK" ? null : place;
}

export interface ExportPlan {
  totals: InvoicePdfTotals;
  /** The PDF's amounts; a credit note's are negative. */
  amounts: CheckedAmounts;
  isCreditNote: boolean;
  /** Null for ordinary 25 % VAT, which is sent as it always was. */
  vatCase: VatCase | null;
  /**
   * What is missing to place the sale, when a linked credit note may not need
   * it: it is booked where its invoice was (findCreditedExport).
   */
  problem: VatCaseProblem | null;
  supplyType: SupplyType | null;
  /** Set when the VAT situation depends on the client being abroad. */
  foreign: ForeignClient | null;
  original: (InvoiceRow & { lines: LineRow[] }) | null;
}

async function loadTotals(db: Database, invoiceId: string, scope: Scope) {
  const data = await buildInvoicePdfProps({ invoiceId, ...scope, db });
  if (!data) throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
  return invoicePdfTotals(data.pdfProps);
}

export function invoiceScope(scope: Scope) {
  return scope.orgId
    ? eq(invoices.organizationId, scope.orgId)
    : eq(invoices.userId, scope.userId);
}

export async function loadCreditedInvoice(
  db: Pick<Database, "query">,
  invoice: Pick<InvoiceRow, "kind" | "relatedInvoiceId">,
  scope: Scope,
) {
  if (invoice.kind !== "credit_note" || !invoice.relatedInvoiceId) return null;
  return (
    (await db.query.invoices.findFirst({
      where: and(
        eq(invoices.id, invoice.relatedInvoiceId),
        invoiceScope(scope),
      ),
      with: { lines: true },
    })) ?? null
  );
}

/** Services or goods: what the user said, else what the lines show. */
export function knownSupplyType(
  invoice: Pick<InvoiceRow, "vatSupplyType"> & {
    lines: LineRow[];
    timeEntries: unknown[];
  },
  original: (Pick<InvoiceRow, "vatSupplyType"> & { lines: LineRow[] }) | null,
): SupplyType | null {
  return (
    parseSupplyType(invoice.vatSupplyType) ??
    parseSupplyType(original?.vatSupplyType) ??
    // A credit note's lines do not point to the time; the original's do.
    inferSupplyType(original?.lines.length ? original : invoice)
  );
}

/** Whether TimeTrack has linked the invoice to one in the accounting system. */
export function isExportedTo(
  provider: AccountingProviderId,
  invoice:
    | Pick<
        InvoiceRow,
        | "billyInvoiceId"
        | "dineroInvoiceGuid"
        | "economicInvoiceNumber"
        | "economicDraftInvoiceNumber"
      >
    | null
    | undefined,
): boolean {
  if (provider === "billy") return !!invoice?.billyInvoiceId;
  if (provider === "dinero") return !!invoice?.dineroInvoiceGuid;
  return !!(
    invoice?.economicInvoiceNumber || invoice?.economicDraftInvoiceNumber
  );
}

const vatProblem = async (
  provider: AccountingProviderId,
  problem: VatCaseProblem,
) =>
  badRequest(
    await tr("serverErrors", `integrations.vat.${problem}`, {
      provider: PROVIDER_NAMES[provider],
    }),
  );

/** Reads the invoice's amounts and VAT situation, or says what is missing. */
export async function planExport(
  db: Database,
  provider: AccountingProviderId,
  invoice: InvoiceRow & { lines: LineRow[]; timeEntries: unknown[] },
  client: ClientPlace,
  scope: Scope,
  answers: ExportAnswers,
): Promise<ExportPlan> {
  const isCreditNote = invoice.kind === "credit_note";
  const totals = await loadTotals(db, invoice.id, scope);
  const original = await loadCreditedInvoice(db, invoice, scope);
  const supplyType =
    answers.supplyType ?? knownSupplyType(invoice, original) ?? null;
  const result = resolveVatCase({
    totals,
    vatTreatment: invoice.vatTreatment,
    isCreditNote,
    supplyType,
    client,
  });
  const problem = result.kind === "problem" ? result.problem : null;
  if (problem && !isExportedTo(provider, original)) {
    throw await vatProblem(provider, problem);
  }
  // Only sales with 0 % VAT have a problem; which kind, the original tells.
  const vatCase =
    result.kind === "special" ? result.vatCase : problem ? "zero_rate" : null;
  const abroad = !!vatCase && /^(eu|export)_/.test(vatCase);
  return {
    totals,
    amounts: toAmounts(totals),
    isCreditNote,
    vatCase,
    problem,
    supplyType: abroad ? supplyType : null,
    foreign: abroad ? withCountry(client) : null,
    original,
  };
}

/** The VAT situation's name in the settings and in error messages. */
export function vatCaseName(vatCase: VatCase): Promise<string> {
  return vatCase.startsWith("rate_")
    ? tr("settingsIntegrations", "vat.cases.rate.name", {
        rate: Number(vatCase.slice(5)),
      })
    : tr("settingsIntegrations", `vat.cases.${vatCase}.name`);
}

/**
 * The place in the user's books for a special VAT situation. Null when a
 * seller without VAT has made no choice: the user's defaults are used then,
 * and the check of the draft shows whether they add VAT.
 */
export async function pickVatOption(
  provider: AccountingProviderId,
  vatCase: VatCase,
  storedChoices: unknown,
  options: VatOption[],
  defaultId: string | null,
): Promise<VatOption | null> {
  const result = chooseVatOption({
    provider,
    vatCase,
    options,
    saved: readVatChoices(storedChoices, provider)[vatCase],
    defaultId,
  });
  if (result.status === "ok") return result.option;
  if (vatCase === "not_registered") return null;
  throw badRequest(
    await tr("serverErrors", "integrations.vat.chooseInSettings", {
      provider: PROVIDER_NAMES[provider],
      vatCase: await vatCaseName(vatCase),
    }),
  );
}

/**
 * A credit note's lines with the time entries of the lines they credit, so
 * they get the same texts, products and combined time line as the invoice.
 */
export async function withCreditedTime<
  I extends { lines: LineRow[]; timeEntries: unknown[] },
>(db: Database, invoice: I, plan: ExportPlan) {
  const credited = plan.original?.lines.filter((line) => line.timeEntryId);
  if (!credited?.length) return null;
  const entryOf = (line: LineRow) =>
    credited.find(
      (o) =>
        o.sortOrder === line.sortOrder &&
        o.description === line.description &&
        o.quantity === line.quantity,
    )?.timeEntryId ?? null;
  return {
    lines: invoice.lines.map((l) => ({ ...l, timeEntryId: entryOf(l) })),
    timeEntries: await db.query.timeEntries.findMany({
      where: inArray(
        timeEntries.id,
        credited.map((line) => line.timeEntryId as string),
      ),
      with: { project: true, prepaidPackage: true },
    }),
  };
}

const negatedAmounts = (amounts: CheckedAmounts): CheckedAmounts => ({
  ...amounts,
  net: -amounts.net,
  vat: -amounts.vat,
  total: -amounts.total,
});

/** Billy and Dinero credit notes are written with positive amounts. */
export function negated<L extends ProviderLine>(lines: L[]): L[] {
  return lines.map((line) => ({ ...line, unitPrice: round2(-line.unitPrice) }));
}

/** "VAT 925.01 instead of 925.00", or for a note: "… in Billy and 925.00 …". */
export async function describeDifferences(
  differences: AmountDifference[],
  roundedBy?: string,
  locale: string = activeLocale(),
): Promise<string> {
  const format = new Intl.NumberFormat(toIntlLocale(locale), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const show = (value: number | string) =>
    typeof value === "number" ? format.format(value) : value;
  const texts = await Promise.all(
    differences.map((d) =>
      roundedBy && d.field !== "currency"
        ? tr(
            "serverErrors",
            `integrations.rounding.${d.field}`,
            {
              system: roundedBy,
              provider: show(d.provider),
              invoice: show(d.invoice),
            },
            locale,
          )
        : tr(
            "serverErrors",
            `integrations.check.${d.field}`,
            { provider: show(d.provider), invoice: show(d.invoice) },
            locale,
          ),
    ),
  );
  return texts.join(", ");
}

export interface CreditedExport<T> {
  invoice: T;
  /**
   * The booked amounts when the credit note reverses the whole invoice: it
   * must be booked with the same ones, also if they are not quite the PDF's.
   */
  reversed: CheckedAmounts | null;
}

/**
 * The credited invoice as the accounting system has it, so the credit note
 * can refer to it. It must be booked, and with the same amounts as its PDF
 * (or rounded apart from them, as checkDraft allows): a credit note with
 * other VAT would leave the difference in the books.
 * Null when the user exports the credit note without the reference.
 */
export async function findCreditedExport<T>(opts: {
  db: Database;
  provider: AccountingProviderId;
  plan: ExportPlan;
  scope: Scope;
  answers: ExportAnswers;
  /**
   * Null (or a 404) when the system no longer has the invoice, and "deleted"
   * when it says that the user has deleted the draft.
   */
  read: () => Promise<
    (ReadInvoice & { invoice: T; booked: boolean }) | "deleted" | null
  >;
}): Promise<CreditedExport<T> | null> {
  const { original, problem, amounts } = opts.plan;
  const provider = PROVIDER_NAMES[opts.provider];
  const found =
    original && isExportedTo(opts.provider, original)
      ? await opts.read().catch((error) => {
          if (isProviderNotFound(error)) return null;
          throw error;
        })
      : null;
  if (!original || !found || found === "deleted") {
    if (opts.answers.allowUnlinkedCreditNote) {
      if (problem) throw await vatProblem(opts.provider, problem);
      return null;
    }
    throw badRequest(
      await tr(
        "serverErrors",
        // The invoice is issued, so it cannot be exported again.
        found === "deleted"
          ? "integrations.creditNote.originalDeleted"
          : "integrations.creditNote.originalMissing",
        { provider, number: original?.invoiceNumber ?? "" },
      ),
    );
  }
  if (!found.booked) {
    throw badRequest(
      await tr("serverErrors", "integrations.creditNote.originalDraft", {
        provider,
        number: original.invoiceNumber,
      }),
    );
  }
  const totals = await loadTotals(opts.db, original.id, opts.scope);
  const differences = realDifferences(opts.provider, totals, found);
  if (!differences || differences.length > 0) {
    throw badRequest(
      await tr("serverErrors", "integrations.creditNote.originalDiffers", {
        provider,
        number: original.invoiceNumber,
        differences: await describeDifferences(differences ?? []),
      }),
    );
  }
  const isWhole = amountDifferences(toAmounts(totals), negatedAmounts(amounts));
  return {
    invoice: found.invoice,
    reversed:
      isWhole?.length === 0
        ? // None is missing: amountDifferences answered.
          (found.amounts as CheckedAmounts)
        : null,
  };
}

/**
 * Whether a credit note must be booked where its invoice was. The client's
 * country, the answer or the settings can have changed since then, and the
 * amounts are 0 % VAT either way, so only the booked invoice tells. A seller
 * without VAT registration has no VAT return to keep in balance.
 */
export const followsOriginal = (plan: ExportPlan) =>
  plan.isCreditNote && !!plan.vatCase && plan.vatCase !== "not_registered";

/** The one place the credited invoice's lines were booked, else a refusal. */
export async function originalPlace<T extends string | number>(
  provider: AccountingProviderId,
  plan: ExportPlan,
  places: (T | null | undefined)[],
): Promise<T> {
  const [place, ...others] = new Set(
    places.filter((p): p is T => p !== null && p !== undefined),
  );
  if (place !== undefined && others.length === 0) return place;
  throw badRequest(
    await tr("serverErrors", "integrations.creditNote.originalPlace", {
      provider: PROVIDER_NAMES[provider],
      number: plan.original?.invoiceNumber ?? "",
    }),
  );
}

/**
 * The products or accounts for a credit note on an ordinary 25 % invoice: where
 * the invoice's lines were booked, also when the settings have changed since.
 * A line that cannot be matched for certain, or whose old place can no longer be
 * used, gets the one in the settings, so the credit note is not refused. The note
 * tells the user when the place is not the one chosen, or not the invoice's.
 */
export async function placesLikeOriginal<T>(opts: {
  provider: AccountingProviderId;
  plan: ExportPlan;
  lines: Pick<ProviderLine, "description" | "quantity" | "unitPrice">[];
  booked: BookedLine<T>[];
  /** The place in the settings, per line. */
  current: (T | undefined)[];
  /** Which places still give 25 % VAT. Only asked when one would change. */
  usable: () => Promise<T[]>;
}): Promise<{ places: (T | undefined)[]; note: string | null }> {
  const { current } = opts;
  const wanted = creditedPlaces(opts.lines, opts.booked);
  const isCurrent = wanted.every(
    (place, i) => place === null || place === current[i],
  );
  const usable = isCurrent ? [] : await opts.usable();
  const places = wanted.map((place, i) =>
    place !== null && usable.includes(place) ? place : current[i],
  );
  const notes = [
    places.some((place, i) => place !== current[i]) &&
      (await placeNote("placedLikeInvoice", opts.provider, opts.plan)),
    places.some((place, i) => place !== wanted[i]) &&
      (await placeNote("placedBySettings", opts.provider, opts.plan)),
  ];
  return { places, note: joinNotes(...notes) };
}

/** Tells the user where an ordinary credit note was booked. */
export const placeNote = (
  key: "placedLikeInvoice" | "placedBySettings",
  provider: AccountingProviderId,
  plan: ExportPlan,
) =>
  tr("serverErrors", `integrations.creditNote.${key}`, {
    provider: PROVIDER_NAMES[provider],
    number: plan.original?.invoiceNumber ?? "",
  });

/** The notes for the user as one text, or null when there are none. */
export const joinNotes = (...notes: (string | false | null | undefined)[]) =>
  notes.filter(Boolean).join(" ") || null;

type ExportedInvoice = Pick<InvoiceRow, "kind" | "invoiceNumber">;

/**
 * What is left to do in TimeTrack when the user has booked the draft there. A
 * credit note is settled from the start. No sync finds a draft in e-conomic
 * that has only a placeholder number here, since that number is not sent.
 */
const afterBooking = (
  provider: AccountingProviderId,
  invoice: ExportedInvoice,
): "nothing" | "mark" | "sync" =>
  invoice.kind === "credit_note"
    ? "nothing"
    : provider === "economic" && isDraftInvoiceNumber(invoice.invoiceNumber)
      ? "mark"
      : "sync";

/**
 * Books the exported draft. When that fails, the draft is still linked and a
 * new export is refused, so the user is told where to finish it. Only the
 * system's own refusal means that it was not booked. A mail chosen with the
 * booking is sent after it, so it was not sent.
 */
export async function bookDraft<T>(
  provider: AccountingProviderId,
  invoice: ExportedInvoice,
  book: () => Promise<T>,
  sendsEmail = false,
): Promise<T> {
  try {
    return await book();
  } catch (error) {
    throw badRequest(
      await tr(
        "serverErrors",
        isDefiniteSendFailure(error)
          ? "integrations.booking.failed"
          : "integrations.booking.uncertain",
        {
          provider: PROVIDER_NAMES[provider],
          next: afterBooking(provider, invoice),
          mail: sendsEmail ? "unsent" : "none",
          message:
            error instanceof Error
              ? error.message
              : await tr("serverErrors", "common.unknownError"),
        },
      ),
    );
  }
}

/** The refusal of a second export; a draft must be booked in the system. */
export async function alreadyExported(
  provider: AccountingProviderId,
  invoice: ExportedInvoice,
  isDraft: () => Promise<boolean>,
) {
  const waits = await isDraft().catch((error) => {
    console.error(`[${provider}] reading the exported invoice failed:`, error);
    return false;
  });
  return badRequest(
    waits
      ? await tr("serverErrors", "integrations.booking.waits", {
          provider: PROVIDER_NAMES[provider],
          next: afterBooking(provider, invoice),
        })
      : await tr(
          "serverErrors",
          `integrations.${provider}.invoiceAlreadyExported`,
        ),
  );
}

const REMOVED_OPERATION = "delete_invoice_draft";

/**
 * How many drafts of the invoice are gone again: deleted by TimeTrack, or not
 * in the accounting system when the user looked.
 */
export async function countRemovedDrafts(
  db: Pick<Database, "select">,
  provider: AccountingProviderId,
  invoice: ProviderLogInvoice,
): Promise<number> {
  const [row] = await db
    .select({ removed: count() })
    .from(integrationSyncLogs)
    .where(
      or(
        providerInvoiceLogFilter(provider, REMOVED_OPERATION, {
          invoiceId: invoice.id,
        }),
        providerInvoiceLogFilter(provider, CREATE_OPERATION, {
          invoiceId: invoice.id,
          checkedByUser: true,
        }),
      ),
    );
  return row?.removed ?? 0;
}

/**
 * Reads the linked draft back and compares it with the PDF. On a difference
 * the draft is deleted and the link removed, so nothing wrong is booked and
 * no draft is left behind. A draft that could not be read or deleted, or that
 * an earlier attempt made, stays linked, and the message says so.
 *
 * An ordinary 25 % invoice may be 0.01 off per amount, since the systems round
 * differently, and in Dinero half an øre per line. A credit note may not, but
 * one that reverses a whole invoice is compared with that invoice as it was
 * booked. Answers with what was read, and with a note to the user when the
 * amounts are not the PDF's.
 */
export async function checkDraft(opts: {
  db: Database;
  provider: AccountingProviderId;
  invoice: ProviderLogInvoice;
  userId: string;
  externalId: string | number;
  plan: ExportPlan;
  /** The booked amounts a credit note reverses (findCreditedExport). */
  reversed?: CheckedAmounts | null;
  /** False for a draft found from an earlier attempt. */
  createdNow: boolean;
  /** `placedRight` is false when the draft got another VAT than the one chosen. */
  read: () => Promise<
    ReadInvoice & { isCreditNote?: boolean; placedRight?: boolean }
  >;
  remove: () => Promise<unknown>;
}): Promise<{ note: string | null; read: ReadInvoice }> {
  const { db, invoice, plan } = opts;
  const provider = PROVIDER_NAMES[opts.provider];
  const unread = async () =>
    badRequest(
      await tr("serverErrors", "integrations.check.unread", { provider }),
    );
  const read = await opts.read().catch((error) => {
    console.error(`[${provider}] reading the draft back failed:`, error);
    return null;
  });
  if (!read) throw await unread();
  await saveExportedDueDate(
    db,
    opts.provider,
    { invoiceId: invoice.id, externalId: opts.externalId },
    read.dueDate,
  );

  // e-conomic has no document type: there the sign makes the credit note.
  const signless = plan.isCreditNote && opts.provider !== "economic";
  const differencesFrom = (wanted: CheckedAmounts) =>
    amountDifferences(
      signless ? withoutSign(wanted) : wanted,
      signless ? withoutSign(read.amounts) : read.amounts,
    );
  const differences = differencesFrom(plan.amounts);
  const fromBooked = opts.reversed
    ? differencesFrom(negatedAmounts(opts.reversed))
    : null;
  if (!differences) throw await unread();
  const reasons: string[] = [];
  if (fromBooked) {
    if (fromBooked.length > 0) {
      reasons.push(
        await tr("serverErrors", "integrations.check.booked", {
          differences: await describeDifferences(fromBooked),
        }),
      );
    }
  } else if (
    differences.length > 0 &&
    (plan.isCreditNote ||
      plan.vatCase ||
      !isRoundingDifference(
        differences,
        roundingLimit(opts.provider, read.productLines),
      ))
  ) {
    reasons.push(await describeDifferences(differences));
  }
  if ((read.isCreditNote ?? plan.isCreditNote) !== plan.isCreditNote) {
    reasons.push(await tr("serverErrors", "integrations.check.kind"));
  }
  if (read.placedRight === false) {
    reasons.push(await tr("serverErrors", "integrations.check.placement"));
  }
  if (reasons.length === 0) {
    if (differences.length === 0) return { note: null, read };
    const note = await tr("serverErrors", "integrations.rounding.note", {
      differences: await describeDifferences(differences, provider),
    });
    return { note, read };
  }

  let removed = false;
  if (opts.createdNow) {
    removed = await opts.remove().then(
      () => true,
      (error) => {
        console.error(`[${provider}] deleting the draft failed:`, error);
        return false;
      },
    );
  }
  if (removed) {
    await db
      .update(invoices)
      .set({
        ...(opts.provider === "billy" && { billyInvoiceId: null }),
        ...(opts.provider === "dinero" && { dineroInvoiceGuid: null }),
        ...(opts.provider === "economic" && {
          economicDraftInvoiceNumber: null,
        }),
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, invoice.id));
    await db.insert(integrationSyncLogs).values({
      userId: opts.userId,
      organizationId: invoice.organizationId,
      integrationType: opts.provider,
      operation: REMOVED_OPERATION,
      status: "success",
      itemsProcessed: 0,
      itemsFailed: 0,
      metadata: { invoiceId: invoice.id, externalId: opts.externalId },
    });
  }
  throw badRequest(
    await tr(
      "serverErrors",
      removed
        ? "integrations.check.differsRemoved"
        : "integrations.check.differsKept",
      { provider, differences: reasons.join(", ") },
    ),
  );
}
