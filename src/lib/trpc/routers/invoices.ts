import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { toIntlLocale } from "@/i18n/format-locale";
import { activeLocale, st, tr } from "@/i18n/server-text";
import {
  loadInvoiceNudges,
  loadInvoicePreview,
} from "@/lib/adoption/nudge-data";
import type { AfterCommitEffect } from "@/lib/autopilot/auto-apply";
import {
  clients,
  companyProfiles,
  invoiceLines,
  invoices,
  invoiceTemplates,
  timeEntries,
} from "@/lib/db/schema";
import { nonDemoTime } from "@/lib/demo/time";
import { sendInvoiceEmail } from "@/lib/email/invoice";
import {
  formatCurrency,
  roundMoney,
  sumMoney,
  toLocalDateStr,
} from "@/lib/format";
import {
  buildInvoicePdfProps,
  renderInvoicePdfBuffer,
} from "@/lib/invoice-pdf";
import { clientVatTreatmentSql } from "@/lib/invoices/client-vat-treatment";
import {
  draftInvoiceNumber,
  isDraftInvoiceNumber,
} from "@/lib/invoices/draft-number";
import {
  addDays,
  resolveDueDate,
  sendFirstInvoiceMilestone,
} from "@/lib/invoices/draft-steps";
import { invoiceDate } from "@/lib/invoices/invoice-date";
import {
  issuedDates,
  issuedValues,
  loadIssuedVatValues,
  storeIssuedValues,
} from "@/lib/invoices/issued-values";
import { storedLineAmount } from "@/lib/invoices/line-amount";
import { lockInvoiceStatus } from "@/lib/invoices/lock-status";
import {
  assertPricesSet,
  loadMissingPriceLines,
  markMissingPrices,
  missingPricesOfNewInvoice,
  refuseMissingPrices,
  setMissingPrices,
  sumMissingHours,
} from "@/lib/invoices/missing-prices";
import {
  computeNextInvoiceNumber,
  ensureRealInvoiceNumber,
} from "@/lib/invoices/numbering";
import { invoicePdfTotals } from "@/lib/invoices/pdf-totals";
import { loadInvoicePreviewLines } from "@/lib/invoices/preview-lines";
import {
  invoiceNotesWithProjectDefault,
  projectOrClientTerms,
  singleProjectDefaults,
} from "@/lib/invoices/project-defaults";
import {
  findUncertainProviderEmail,
  getProviderEmailStates,
  resolveUncertainProviderEmail,
} from "@/lib/invoices/provider-export-state";
import { invoiceSendBlocker } from "@/lib/invoices/send-guard";
import {
  invoiceSendReview,
  reviewedInvoiceSchema,
} from "@/lib/invoices/send-review";
import { exportTermsDays } from "@/lib/invoices/terms-days";
import {
  entryInvoiceLines,
  findInvoiceableEntries,
  invoiceableEntriesFilter,
  isEntryTotal,
} from "@/lib/invoicing/entry-lines";
import { withInvoiceHours } from "@/lib/invoicing/entry-rounding";
import { INVOICE_PREVIEW_PERIODS } from "@/lib/invoicing/invoice-preview";
import {
  hasMissingRate,
  sumHoursWithoutRate,
} from "@/lib/invoicing/missing-rate";
import {
  RESOLVED_CLIENT_ID,
  unbilledTimeEntryFilter,
} from "@/lib/invoicing/unbilled";
import { releaseJobItems, releaseJobItemsForInvoice } from "@/lib/jobs/billing";
import { lineMoney } from "@/lib/money";
import { getOrgLanguage } from "@/lib/org/region.server";
import { logOrgAudit } from "@/lib/org-audit";
import { trackEvent } from "@/lib/telemetry/track";
import { copenhagenToday, entryDateFromStr } from "@/lib/time/copenhagen";
import { rateLimiter, userRateLimitKey } from "@/lib/utils/rate-limiter";
import { emitWebhookEvent } from "@/lib/webhooks/events";
import { appCodeError } from "../app-code";
import { badRequest, conflict, Errors } from "../errors";
import { moduleReadProcedure, moduleWriteProcedure, router } from "../trpc";
import { assertClientAccess, getAccessibleClientIds } from "./clientAccess";

// Custom validator for monetary amounts
const monetaryAmount = z
  .string()
  .min(1, { error: () => st("zod.amountRequired") })
  .refine(
    (val) => {
      const num = parseFloat(val);
      return !Number.isNaN(num) && num > 0;
    },
    { error: () => st("zod.amountPositive") },
  )
  .refine(
    (val) => {
      const num = parseFloat(val);
      return num <= 100_000_000; // Max 100 million
    },
    { error: () => st("zod.amountTooLarge") },
  )
  .refine(
    (val) => {
      // Max 2 decimal places
      const parts = val.split(".");
      return parts.length === 1 || (parts[1] && parts[1].length <= 2);
    },
    { error: () => st("zod.amountDecimals") },
  );

const invoiceInput = z.object({
  clientId: z.string().uuid({ error: () => st("zod.selectClient") }),
  // 0 er kun gyldigt som summen af de valgte poster, se create.
  amount: z.union([z.string().regex(/^0+(\.0{1,2})?$/), monetaryAmount], {
    error: () => st("zod.amountPositive"),
  }),
  status: z
    .enum(["draft", "sent", "paid", "overdue"])
    .default("draft")
    .optional(),
  issueDate: z
    .string()
    .min(1, { error: () => st("zod.issueDateRequired") })
    .max(30),
  dueDate: z.string().max(30).optional(),
  templateId: z.string().uuid().optional(),
  notes: z.string().max(5000).optional(),
  timeEntryIds: z.array(z.string().uuid()).optional(),
});

const updateInvoiceInput = z.object({
  id: z.string().uuid(),
  status: z.enum(["draft", "sent", "paid", "overdue"]).optional(),
  amount: monetaryAmount.optional(),
  templateId: z.string().uuid().nullable().optional(),
  dueDate: z.string().max(30).optional(),
  paidDate: z.string().max(30).optional(),
  notes: z.string().max(5000).optional(),
  // Billy-faktura der allerede findes (fx oprettet i Billy), så betalingssync
  // kan følge den. Metadata — tilladt også på udstedte fakturaer.
  billyInvoiceId: z.string().min(1).max(255).nullable().optional(),
});

// Invoice state machine - defines valid status transitions
type InvoiceStatus = "draft" | "sent" | "paid" | "overdue" | "deleted";

const INVOICE_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  draft: ["sent", "deleted"], // Draft can be sent or deleted
  // En udstedt faktura er laast (#195) — sent kan IKKE trakkes tilbage til
  // kladde; rettelser sker via kreditnota (dansk momskrav).
  sent: ["paid", "overdue"],
  overdue: ["paid", "sent"], // Overdue can be paid or extended (back to sent)
  paid: [], // Paid is a final state - no further transitions
  deleted: [], // Deleted is a final state - no further transitions
};

/** The caller's invoice (org or solo scope) with per-member client access. */
async function findAccessibleInvoice(
  ctx: {
    db: typeof import("@/lib/db").db;
    session: { user: { id: string } };
    orgId: string | null;
  },
  id: string,
) {
  const userId = ctx.session.user.id;
  const invoice = await ctx.db.query.invoices.findFirst({
    where: and(
      eq(invoices.id, id),
      ctx.orgId
        ? eq(invoices.organizationId, ctx.orgId)
        : eq(invoices.userId, userId),
    ),
  });
  if (!invoice) throw Errors.invoiceNotFound();
  await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);
  return invoice;
}

function canTransition(from: InvoiceStatus, to: InvoiceStatus): boolean {
  return INVOICE_TRANSITIONS[from]?.includes(to) ?? false;
}

function getTransitionError(from: InvoiceStatus, to: InvoiceStatus): string {
  const statusNames: Record<InvoiceStatus, string> = {
    draft: st("invoices.status.draft"),
    sent: st("invoices.status.sent"),
    paid: st("invoices.status.paid"),
    overdue: st("invoices.status.overdue"),
    deleted: st("invoices.status.deleted"),
  };

  if (from === "paid") {
    return st("invoices.transition.paid");
  }
  if (from === "deleted") {
    return st("invoices.transition.deleted");
  }
  return st("invoices.transition.generic", {
    from: statusNames[from],
    to: statusNames[to],
  });
}

// Recompute an invoice's stored total from its current lines. saveLines does
// this inline; the granular line ops (createLine/updateLine/deleteLine) must
// too, or invoice.amount drifts out of sync with the visible line sum.
export async function recalcInvoiceTotal(
  tx: Parameters<Parameters<typeof import("@/lib/db").db.transaction>[0]>[0],
  invoiceId: string,
) {
  const lines = await tx.query.invoiceLines.findMany({
    where: eq(invoiceLines.invoiceId, invoiceId),
    columns: { amount: true },
  });
  const total = sumMoney(lines.map((l) => l.amount));
  await tx
    .update(invoices)
    .set({ amount: total.toFixed(2), updatedAt: new Date() })
    .where(eq(invoices.id, invoiceId));
}

/** Linjens tal, som de gemmes, eller BAD_REQUEST ved et ugyldigt tal. */
async function requireLineAmount(line: {
  quantity?: string;
  unitPrice: string;
}) {
  const numbers = storedLineAmount(line);
  if (!numbers) {
    throw badRequest(await tr("serverErrors", "invoices.lineNumberInvalid"));
  }
  return numbers;
}

type InvoiceTx = Parameters<
  Parameters<typeof import("@/lib/db").db.transaction>[0]
>[0];

/**
 * Webhooks and mails. A caller that runs the procedure in its own transaction
 * (the desktop import) gets them to send after its commit.
 */
async function afterCommit(
  ctx: {
    db: typeof import("@/lib/db").db;
    afterCommit?: (effect: AfterCommitEffect) => void;
  },
  effect: AfterCommitEffect,
) {
  if (ctx.afterCommit) ctx.afterCommit(effect);
  else await effect(ctx.db);
}

// The billed-invariant in one place: a time entry is isBilled ⟺ it has an
// active invoice line. Every path that adds/removes a line must go through
// these so the invariant can't drift (cf. the bugs fixed across it.52/55/56/57).

// Mark time entries billed against an invoice. Tenant-scoped; silently skips
// ineligible entries (already billed, prepaid, or belonging to another tenant).
// Returns how many were actually marked so callers can validate.
// Eksporteres til desktop-sync'en, der opretter fakturalinjer ad samme vej.
// `clientId` er fakturaens kunde: poster for en anden kunde springes over.
export async function markEntriesBilled(
  tx: InvoiceTx,
  entryIds: string[],
  invoiceId: string,
  orgId: string | null | undefined,
  userId: string,
  clientId: string,
): Promise<number> {
  if (entryIds.length === 0) return 0;
  const marked = await tx
    .update(timeEntries)
    .set({ isBilled: true, invoiceId })
    .where(
      and(
        inArray(timeEntries.id, entryIds),
        unbilledTimeEntryFilter({ userId, orgId }),
        nonDemoTime(),
        sql`${RESOLVED_CLIENT_ID} = ${clientId}`,
      ),
    )
    .returning({ id: timeEntries.id });
  return marked.length;
}

/** Tidspostens felter, som en fakturalinje bygges af. */
const LINE_SOURCE_COLUMNS = {
  hours: true,
  billableRate: true,
  description: true,
  date: true,
  projectId: true,
} as const;

function lineSourceKey(
  entry: Pick<
    typeof timeEntries.$inferSelect,
    keyof typeof LINE_SOURCE_COLUMNS
  >,
): string {
  return JSON.stringify([
    entry.hours,
    entry.billableRate,
    entry.description,
    entry.date,
    entry.projectId,
  ]);
}

/**
 * Fakturaen er bygget af `read`, som blev læst før markEntriesBilled. Er en
 * post rettet eller flyttet til et andet projekt imens, passer linjen, fristen
 * og teksten ikke længere til den. Kaldes efter markeringen: dens rækkelåse
 * holder posterne faste herfra.
 */
async function assertEntriesUnchanged(
  tx: InvoiceTx,
  read: readonly (typeof timeEntries.$inferSelect)[],
) {
  const current = await tx.query.timeEntries.findMany({
    where: inArray(
      timeEntries.id,
      read.map((e) => e.id),
    ),
    columns: { id: true, ...LINE_SOURCE_COLUMNS },
  });
  // Sammenlign de registrerede timer, ikke kundens afrundede.
  const keys = new Map(read.map((e) => [e.id, lineSourceKey(e)]));
  if (current.some((e) => keys.get(e.id) !== lineSourceKey(e))) {
    throw conflict(await tr("serverErrors", "invoices.timeEntryChanged"));
  }
}

// Release time entries (un-bill) so they can be invoiced again.
// Eksporteres fordi desktop-sync'en rører de samme rækker og skal frigive
// tidsposterne på samme måde — ellers forblev en slettet linje faktureret.
export async function releaseEntries(tx: InvoiceTx, entryIds: string[]) {
  if (entryIds.length === 0) return;
  await tx
    .update(timeEntries)
    .set({ isBilled: false, invoiceId: null })
    .where(inArray(timeEntries.id, entryIds));
}

/**
 * Timer-first (#91): virksomhedsoplysningerne kræves først, når den første
 * faktura laves, uanset om den laves fra formularen eller fra registreret tid.
 */
export async function assertCompanyProfileForFirstInvoice(
  db: Pick<typeof import("@/lib/db").db, "query">,
  userId: string,
  orgId: string | null | undefined,
) {
  const profile = await db.query.companyProfiles.findFirst({
    where: orgId
      ? eq(companyProfiles.organizationId, orgId)
      : eq(companyProfiles.userId, userId),
    columns: { id: true },
  });
  if (!profile) {
    // appCode, så web kan vise vejen til oplysningerne uden at matche på den
    // oversatte tekst.
    throw appCodeError(
      "BAD_REQUEST",
      "COMPANY_PROFILE_REQUIRED",
      await tr("serverErrors", "invoices.companyProfileMissing"),
    );
  }
}

export const invoicesRouter = router({
  // Get all invoices for the current user
  list: moduleReadProcedure("invoices")
    .input(
      z
        .object({
          clientId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(1000).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      // Bounded payload (#186 fase 2): default 500 nyeste; widgets scoper
      // med clientId + lav limit i stedet for at filtrere i klienten.
      const limit = input?.limit ?? 500;

      // Per-medlem klientadgang skubbes ned i SQL (#186) — før blev ALLE
      // fakturaer hentet (med client-join) og filtreret i JS.
      const accessibleIds = ctx.orgId
        ? await getAccessibleClientIds(ctx.db, ctx.session.user.id, ctx.orgId)
        : null;

      if (accessibleIds !== null && accessibleIds.length === 0) {
        return [];
      }
      if (
        input?.clientId &&
        accessibleIds !== null &&
        !accessibleIds.includes(input.clientId)
      ) {
        return [];
      }

      return ctx.db.query.invoices.findMany({
        where: and(
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
          input?.clientId ? eq(invoices.clientId, input.clientId) : undefined,
          accessibleIds !== null && !input?.clientId
            ? inArray(invoices.clientId, accessibleIds)
            : undefined,
        ),
        orderBy: [desc(invoices.createdAt)],
        limit,
        with: {
          client: {
            columns: { id: true, name: true, company: true, email: true },
          },
        },
      });
    }),

  // Side-baseret liste til REST-API'et og MCP (#573). `list` har en default
  // på 500 og returnerer et array, så GET /api/v1/invoices stoppede tavst ved
  // faktura nummer 500 og rapporterede 500 som total. Her pagineres, filtreres
  // og sorteres i databasen, og totalen tælles med de samme betingelser.
  // `list` er uændret, så dashboardets kaldere ikke berøres.
  listPage: moduleReadProcedure("invoices")
    .input(
      z.object({
        clientId: z.string().uuid().optional(),
        status: z.string().max(50).optional(),
        limit: z.number().int().min(1).max(500).default(25),
        offset: z.number().int().min(0).default(0),
        sortBy: z
          .enum(["createdAt", "status", "amount", "issueDate", "dueDate"])
          .default("createdAt"),
        sortOrder: z.enum(["asc", "desc"]).default("desc"),
      }),
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Samme adgangsregel som getByClient: en kunde man ikke har adgang til,
      // er en fejl — ikke en tom liste.
      if (input.clientId) {
        await assertClientAccess(ctx.db, userId, ctx.orgId, input.clientId);
      }
      const accessibleIds =
        ctx.orgId && !input.clientId
          ? await getAccessibleClientIds(ctx.db, userId, ctx.orgId)
          : null;
      if (accessibleIds !== null && accessibleIds.length === 0) {
        return { invoices: [], total: 0 };
      }

      const where = and(
        ctx.orgId
          ? eq(invoices.organizationId, ctx.orgId)
          : eq(invoices.userId, userId),
        input.clientId ? eq(invoices.clientId, input.clientId) : undefined,
        accessibleIds !== null
          ? inArray(invoices.clientId, accessibleIds)
          : undefined,
        input.status ? eq(invoices.status, input.status) : undefined,
      );

      const sortColumn = {
        createdAt: invoices.createdAt,
        status: invoices.status,
        amount: invoices.amount,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
      }[input.sortBy];

      const [totalRow] = await ctx.db
        .select({ value: count() })
        .from(invoices)
        .where(where);

      const rows = await ctx.db.query.invoices.findMany({
        where,
        // id som sidste nøgle, så rækker med samme sorteringsværdi ikke
        // skifter side mellem to kald.
        // NULLS LAST i begge retninger, som den tidligere sortering i
        // hukommelsen: fakturaer uden forfaldsdato skal ikke stå øverst.
        orderBy: [
          input.sortOrder === "asc"
            ? sql`${sortColumn} asc nulls last`
            : sql`${sortColumn} desc nulls last`,
          desc(invoices.createdAt),
          desc(invoices.id),
        ],
        limit: input.limit,
        offset: input.offset,
        with: {
          client: {
            columns: { id: true, name: true, company: true, email: true },
          },
        },
      });

      return { invoices: rows, total: totalRow?.value ?? 0 };
    }),

  // Get invoices by client
  getByClient: moduleReadProcedure("invoices")
    .input(z.object({ clientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertClientAccess(ctx.db, userId, ctx.orgId, input.clientId);

      const clientInvoices = await ctx.db.query.invoices.findMany({
        where: and(
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
          eq(invoices.clientId, input.clientId),
        ),
        orderBy: [desc(invoices.createdAt)],
      });

      return clientInvoices;
    }),

  // Get a single invoice by ID
  getById: moduleReadProcedure("invoices")
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const invoice = await ctx.db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.id),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
        with: {
          client: true,
          timeEntries: {
            columns: {
              id: true,
              date: true,
              description: true,
              hours: true,
              billableRate: true,
            },
            with: {
              project: { columns: { id: true, name: true } },
            },
            orderBy: [desc(timeEntries.date)],
            limit: 500,
          },
        },
      });

      if (!invoice) {
        throw Errors.invoiceNotFound();
      }
      // Respect per-member client access on direct id lookup.
      await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);

      const missingPriceLines = await loadMissingPriceLines(ctx.db, invoice.id);
      return {
        ...invoice,
        /** Timer uden timepris; deres linjer står til 0. */
        hoursWithoutRate: sumMissingHours(missingPriceLines),
        /** Linjer, der mangler en pris; fakturaen kan ikke sendes før. */
        missingPriceLines,
      };
    }),

  // Get next invoice number (preview only — actual number assigned inside
  // create transaction). Uses the same computeNextInvoiceNumber helper as
  // the actual create path so preview matches the final value.
  getNextInvoiceNumber: moduleReadProcedure("invoices").query(
    async ({ ctx }) => {
      const userId = ctx.session.user.id;
      return ctx.db.transaction((tx) =>
        computeNextInvoiceNumber(tx, userId, ctx.orgId),
      );
    },
  ),

  // Get uninvoiced time entries for a client
  getUninvoicedTimeEntries: moduleWriteProcedure("invoices")
    .input(z.object({ clientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Verify client belongs to user/org first
      const client = await ctx.db.query.clients.findFirst({
        where: and(
          eq(clients.id, input.clientId),
          eq(clients.isDemoData, false),
          ctx.orgId
            ? eq(clients.organizationId, ctx.orgId)
            : eq(clients.userId, userId),
        ),
      });

      if (!client) {
        throw Errors.clientNotFound();
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, client.id);

      // Get all time entries for this client that haven't been invoiced
      const entries = await ctx.db.query.timeEntries.findMany({
        where: and(
          invoiceableEntriesFilter({ userId, orgId: ctx.orgId }),
          sql`${RESOLVED_CLIENT_ID} = ${input.clientId}`,
        ),
        // Kostprisen er kun for administratorer (memberRates).
        columns: { costRate: false },
        orderBy: [desc(timeEntries.date)],
        with: {
          project: true,
        },
      });

      return withInvoiceHours(ctx.db, client, entries);
    }),

  // Create a new invoice
  create: moduleWriteProcedure("invoices")
    .input(invoiceInput)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertClientAccess(ctx.db, userId, ctx.orgId, input.clientId);

      // Check if this is the user's/org's first invoice (before creating)
      const existingInvoices = await ctx.db.query.invoices.findMany({
        where: ctx.orgId
          ? eq(invoices.organizationId, ctx.orgId)
          : eq(invoices.userId, userId),
        limit: 1,
      });
      const isFirstInvoice = existingInvoices.length === 0;

      // Timer-first (#91): virksomhedsoplysninger er ikke længere et
      // onboarding-trin — de kræves først her, når de skal stå på fakturaen.
      if (isFirstInvoice) {
        await assertCompanyProfileForFirstInvoice(ctx.db, userId, ctx.orgId);
      }

      // Use transaction to ensure atomicity
      const newInvoice = await ctx.db.transaction(async (tx) => {
        // Verify client belongs to user/org
        const client = await tx.query.clients.findFirst({
          where: and(
            eq(clients.id, input.clientId),
            eq(clients.isDemoData, false),
            ctx.orgId
              ? eq(clients.organizationId, ctx.orgId)
              : eq(clients.userId, userId),
          ),
        });

        if (!client) {
          throw Errors.clientNotFound();
        }
        await assertClientAccess(tx, userId, ctx.orgId, client.id);

        // Template pr. faktura (#201): valgfri, skal tilhøre scope
        if (input.templateId) {
          const tpl = await tx.query.invoiceTemplates.findFirst({
            where: and(
              eq(invoiceTemplates.id, input.templateId),
              ctx.orgId
                ? eq(invoiceTemplates.organizationId, ctx.orgId)
                : eq(invoiceTemplates.userId, userId),
            ),
            columns: { id: true },
          });
          if (!tpl) {
            throw badRequest(
              await tr("serverErrors", "invoices.templateNotFound"),
            );
          }
        }

        // Every selected entry must be billable now; skipping one would leave
        // its hours in the amount and still open for the next invoice.
        const entries = input.timeEntryIds?.length
          ? await findInvoiceableEntries(
              tx,
              { userId, orgId: ctx.orgId, clientId: input.clientId },
              input.timeEntryIds,
            )
          : [];
        if (!entries) throw Errors.timeEntriesNotFound();
        const projectDefaults = singleProjectDefaults(entries, input.clientId);
        const issueDateParsed = invoiceDate(input.issueDate);
        const dueDate = await resolveDueDate(
          tx,
          { userId, orgId: ctx.orgId },
          {
            dueDate: input.dueDate,
            from: issueDateParsed,
            clientTerms: projectOrClientTerms(
              projectDefaults,
              client.paymentTermsDays,
            ),
            templateId: input.templateId,
          },
        );

        const billedEntries = await withInvoiceHours(tx, client, entries);
        const entryLines = entryInvoiceLines(billedEntries);
        // A total the user typed instead of the entries' sum stands, without
        // lines that would add up to something else.
        const addLines =
          entryLines.length > 0 &&
          isEntryTotal(Number.parseFloat(input.amount), entryLines);
        if (
          Number(input.amount) === 0 &&
          !(addLines && entries.some(hasMissingRate))
        ) {
          throw badRequest(st("zod.amountPositive"));
        }

        // Kladder forbruger ikke numre af den fortlobende serie (#196) —
        // det rigtige nummer tildeles forst ved udstedelse.
        const status = input.status || "draft";
        if (status !== "draft") {
          await refuseMissingPrices(
            missingPricesOfNewInvoice(
              Number(input.amount),
              entries,
              billedEntries,
            ),
          );
        }
        const invoiceNumber =
          status === "draft"
            ? draftInvoiceNumber(await getOrgLanguage(tx, ctx.orgId, userId))
            : await computeNextInvoiceNumber(tx, userId, ctx.orgId);

        // Create the invoice
        const [invoice] = await tx
          .insert(invoices)
          .values({
            invoiceNumber,
            clientId: input.clientId,
            userId,
            organizationId: ctx.orgId,
            amount: addLines
              ? sumMoney(entryLines.map((l) => l.amount)).toFixed(2)
              : input.amount,
            status,
            issueDate: issueDateParsed,
            dueDate,
            templateId: input.templateId || null,
            notes:
              invoiceNotesWithProjectDefault(input.notes, projectDefaults) ||
              null,
            // Fastfrosset fra kunden (#1359), se invoices.vatTreatment.
            vatTreatment: clientVatTreatmentSql(input.clientId),
            ...(status !== "draft" &&
              (await loadIssuedVatValues(tx, {
                userId,
                organizationId: ctx.orgId,
                templateId: input.templateId,
              }))),
          })
          .returning();

        if (entries.length > 0) {
          const marked = await markEntriesBilled(
            tx,
            entries.map((e) => e.id),
            invoice.id,
            ctx.orgId,
            userId,
            input.clientId,
          );
          // A simultaneous invoice took one of them: roll everything back.
          if (marked !== entries.length) throw Errors.timeEntriesNotFound();
          await assertEntriesUnchanged(tx, entries);
          if (addLines) {
            await tx
              .insert(invoiceLines)
              .values(entryLines.map((l) => ({ ...l, invoiceId: invoice.id })));
            await markMissingPrices(tx, invoice.id);
          }
        }

        return {
          invoice,
          clientName: client.name,
          hoursWithoutRate: addLines ? sumHoursWithoutRate(billedEntries) : 0,
        };
      });

      await afterCommit(ctx, async (db) => {
        if (isFirstInvoice) {
          await sendFirstInvoiceMilestone(
            db,
            { userId, orgId: ctx.orgId },
            {
              invoiceNumber: newInvoice.invoice.invoiceNumber,
              amount: parseFloat(input.amount),
              clientName: newInvoice.clientName,
            },
          );
        }

        emitWebhookEvent({
          userId,
          orgId: ctx.orgId,
          eventType: "invoice.created",
          eventId: newInvoice.invoice.id,
          data: { invoice: newInvoice.invoice },
          clientId: newInvoice.invoice.clientId,
        });

        trackEvent({
          userId,
          orgId: ctx.orgId,
          event: "invoice.created",
        });
      });

      return {
        ...newInvoice.invoice,
        hoursWithoutRate: newInvoice.hoursWithoutRate,
      };
    }),

  // Update an invoice
  update: moduleWriteProcedure("invoices")
    .input(updateInvoiceInput)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const invoice = await findAccessibleInvoice(ctx, input.id);

      // Validate status transition using state machine
      if (input.status && input.status !== invoice.status) {
        const currentStatus = invoice.status as InvoiceStatus;
        const newStatus = input.status as InvoiceStatus;

        if (!canTransition(currentStatus, newStatus)) {
          throw badRequest(getTransitionError(currentStatus, newStatus));
        }
      }

      // Laas udstedte fakturaer (#195): pa sent/overdue tillades kun
      // notes, statusovergange (jf. statemaskinen) og betalingsregistrering
      // (paidDate). amount/dueDate pa en udstedt faktura er et lovbrud —
      // rettelser sker via kreditnota.
      if (invoice.status === "sent" || invoice.status === "overdue") {
        if (
          input.amount !== undefined ||
          input.dueDate !== undefined ||
          input.templateId !== undefined
        ) {
          throw badRequest(
            await tr("serverErrors", "invoices.issuedCannotChange"),
          );
        }
      }

      // Prevent editing paid or deleted invoices (except notes)
      if (invoice.status === "paid" || invoice.status === "deleted") {
        // Only allow notes update for paid invoices
        if (
          invoice.status === "paid" &&
          input.notes !== undefined &&
          !input.status &&
          !input.amount &&
          !input.dueDate &&
          !input.paidDate
        ) {
          const [updatedInvoice] = await ctx.db
            .update(invoices)
            .set({ notes: input.notes, updatedAt: new Date() })
            .where(eq(invoices.id, input.id))
            .returning();
          return updatedInvoice;
        }
        throw badRequest(
          invoice.status === "deleted"
            ? await tr("serverErrors", "invoices.deletedCannotEdit")
            : await tr("serverErrors", "invoices.paidNotesOnly"),
        );
      }

      // Prepare update data
      const updateData: Record<string, unknown> = {
        updatedAt: new Date(),
      };

      if (input.status) updateData.status = input.status;
      if (input.amount) updateData.amount = input.amount;
      if (input.templateId !== undefined) {
        if (input.templateId) {
          const tpl = await ctx.db.query.invoiceTemplates.findFirst({
            where: and(
              eq(invoiceTemplates.id, input.templateId),
              ctx.orgId
                ? eq(invoiceTemplates.organizationId, ctx.orgId)
                : eq(invoiceTemplates.userId, userId),
            ),
            columns: { id: true },
          });
          if (!tpl) {
            throw badRequest(
              await tr("serverErrors", "invoices.templateNotFound"),
            );
          }
        }
        updateData.templateId = input.templateId;
      }
      if (input.dueDate) {
        updateData.dueDate = invoiceDate(input.dueDate);
        // Ældre kladder har et klokkeslæt i fakturadatoen; uden det kan
        // forfaldsdatoen være samme dag. Kun kladder når hertil med en dato.
        updateData.issueDate = invoiceDate(invoice.issueDate);
      }
      if (input.paidDate) updateData.paidDate = new Date(input.paidDate);
      if (input.notes !== undefined) updateData.notes = input.notes;
      if (input.billyInvoiceId !== undefined) {
        updateData.billyInvoiceId = input.billyInvoiceId;
      }

      // If status is changing to "paid", set paidDate if not already set
      if (input.status === "paid" && !invoice.paidDate && !input.paidDate) {
        updateData.paidDate = new Date();
      }

      const updatedInvoice = await ctx.db.transaction(async (tx) => {
        // Valideringen ovenfor er laest uden for transaktionen: laas raekken
        // og afvis hvis statussen er skiftet i mellemtiden (#1110).
        const locked = await lockInvoiceStatus(tx, input.id, invoice.status);
        // Linjerne ejer beløbet: et andet tal her ville stå i oversigter og
        // rykkere, mens PDF'en viser linjernes sum.
        if (
          input.amount !== undefined &&
          Number(input.amount) !== Number(invoice.amount)
        ) {
          const line = await tx.query.invoiceLines.findFirst({
            where: eq(invoiceLines.invoiceId, input.id),
            columns: { id: true },
          });
          if (line) {
            throw badRequest(
              await tr("serverErrors", "invoices.amountFromLines"),
            );
          }
        }
        // Udstedelse: kladdens UDKAST-nummer erstattes af naeste nummer i
        // den fortlobende serie, atomisk med statusskiftet (#196).
        if (input.status === "sent" && invoice.status === "draft") {
          // En kladde uden linjer bedømmes på det beløb, den udstedes med
          if (input.amount) {
            await tx
              .update(invoices)
              .set({ amount: input.amount })
              .where(eq(invoices.id, input.id));
          }
          await assertPricesSet(tx, input.id);
          await ensureRealInvoiceNumber(tx, locked, userId, ctx.orgId);
        }
        const [row] = await tx
          .update(invoices)
          .set(updateData)
          .where(eq(invoices.id, input.id))
          .returning();
        // Efter opdateringen: skabelonen kan være skiftet i samme kald.
        return input.status === "sent" && invoice.status === "draft"
          ? storeIssuedValues(tx, row, userId, {
              keepDueDate: input.dueDate !== undefined,
              keepDates: ctx.keepInvoiceDates,
            })
          : row;
      });

      if (input.status && input.status !== invoice.status) {
        const statusEvent =
          input.status === "paid"
            ? ("invoice.paid" as const)
            : input.status === "sent"
              ? ("invoice.sent" as const)
              : input.status === "overdue"
                ? ("invoice.overdue" as const)
                : null;
        if (statusEvent) {
          emitWebhookEvent({
            userId,
            orgId: ctx.orgId,
            eventType: statusEvent,
            eventId: updatedInvoice.id,
            data: { invoice: updatedInvoice, previousStatus: invoice.status },
            clientId: updatedInvoice.clientId,
          });
        }
      }

      return updatedInvoice;
    }),

  // Delete an invoice (soft delete)
  delete: moduleWriteProcedure("invoices")
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const invoice = await findAccessibleInvoice(ctx, input.id);

      // Only allow deletion of draft invoices
      if (invoice.status !== "draft") {
        throw badRequest(await tr("serverErrors", "invoices.draftsOnlyDelete"));
      }

      // Soft delete + release the invoice's time entries so they can be
      // re-invoiced. Without this, entries stay isBilled=true against a deleted
      // invoice — invisible to "uninvoiced" lists, i.e. silently lost revenue.
      await ctx.db.transaction(async (tx) => {
        // Laas kladden: en samtidig udstedelse maa ikke faa sine nu
        // fakturerede tidsposter frigivet af sletningen (#1110).
        await lockInvoiceStatus(tx, input.id, "draft");

        await tx
          .update(timeEntries)
          .set({ isBilled: false, invoiceId: null })
          .where(eq(timeEntries.invoiceId, input.id));
        // Materialer og kørsel på kladden kan faktureres igen (håndværk)
        await releaseJobItemsForInvoice(tx, input.id);

        await tx
          .update(invoices)
          .set({
            status: "deleted",
            updatedAt: new Date(),
          })
          .where(eq(invoices.id, input.id));
      });

      return { success: true };
    }),

  // Get invoice stats
  getStats: moduleReadProcedure("invoices").query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    // PERF: Aggregate in SQL. Previously loaded every invoice row for the
    // user and iterated 7 times in JavaScript.
    const accessibleIds = ctx.orgId
      ? await getAccessibleClientIds(ctx.db, userId, ctx.orgId)
      : null;
    // An empty list matches nothing: a member without clients sees zeros.
    const scopeFilter = and(
      ctx.orgId
        ? eq(invoices.organizationId, ctx.orgId)
        : eq(invoices.userId, userId),
      accessibleIds !== null
        ? inArray(invoices.clientId, accessibleIds)
        : undefined,
    );
    const rows = await ctx.db
      .select({
        status: invoices.status,
        count: sql<number>`COUNT(*)::int`,
        totalAmount: sql<string>`COALESCE(SUM(CAST(${invoices.amount} AS DECIMAL)), 0)`,
      })
      .from(invoices)
      .where(scopeFilter)
      .groupBy(invoices.status);

    let total = 0;
    let totalInvoiced = 0;
    let totalPaid = 0;
    let totalPending = 0;
    let draft = 0;
    let sent = 0;
    let paid = 0;
    let overdue = 0;
    for (const r of rows) {
      const amount = parseFloat(r.totalAmount as unknown as string);
      total += r.count;
      // Kladder og slettede fakturaer er ikke faktureret.
      if (r.status !== "draft" && r.status !== "deleted") {
        totalInvoiced += amount;
      }
      if (r.status === "paid") {
        paid = r.count;
        totalPaid += amount;
      } else if (r.status === "sent") {
        sent = r.count;
        totalPending += amount;
      } else if (r.status === "overdue") {
        overdue = r.count;
        totalPending += amount;
      } else if (r.status === "draft") {
        draft = r.count;
      }
    }

    return {
      total,
      totalInvoiced: totalInvoiced.toFixed(2),
      totalPaid: totalPaid.toFixed(2),
      totalPending: totalPending.toFixed(2),
      draft,
      sent,
      paid,
      overdue,
    };
  }),

  // Get uninvoiced summary by client/project
  getUninvoicedSummary: moduleWriteProcedure("invoices").query(
    async ({ ctx }) => {
      const userId = ctx.session.user.id;

      const accessibleIds = ctx.orgId
        ? await getAccessibleClientIds(ctx.db, userId, ctx.orgId)
        : null;
      if (accessibleIds !== null && accessibleIds.length === 0) return [];

      // Get all unbilled, non-prepaid time entries
      // Kolonne-trim (#186): kun felterne aggregeringen bruger — før blev
      // fulde rækker + fulde client-rækker (2 joins) loadet i hukommelsen.
      const registered = await ctx.db.query.timeEntries.findMany({
        where: and(
          invoiceableEntriesFilter({ userId, orgId: ctx.orgId }),
          accessibleIds !== null
            ? inArray(RESOLVED_CLIENT_ID, accessibleIds)
            : undefined,
        ),
        columns: {
          id: true,
          hours: true,
          billableRate: true,
          projectId: true,
          clientId: true,
        },
        with: {
          project: {
            columns: { id: true, name: true, clientId: true },
            with: {
              client: {
                columns: { id: true, name: true, roundInvoiceHours: true },
              },
            },
          },
          client: {
            columns: { id: true, name: true, roundInvoiceHours: true },
          },
        },
      });
      const isRounded = (entry: (typeof registered)[number]) =>
        (entry.client ?? entry.project?.client)?.roundInvoiceHours === true;
      const rounded = new Map(
        (
          await withInvoiceHours(
            ctx.db,
            { roundInvoiceHours: true },
            registered.filter(isRounded),
          )
        ).map((entry) => [entry.id, entry]),
      );
      const entries = registered.map((entry) => ({
        ...(rounded.get(entry.id) ?? entry),
        registeredHours: entry.hours,
      }));

      // Group by client
      const clientSummary = new Map<
        string,
        {
          client: { id: string; name: string };
          entries: typeof entries;
          totalHours: number;
          /** De registrerede timer før afrunding */
          registeredHours: number;
          totalAmount: number;
          projects: Map<
            string,
            { name: string; hours: number; amount: number }
          >;
        }
      >();

      for (const entry of entries) {
        // Samme rækkefølge som RESOLVED_CLIENT_ID: postens egen kunde først.
        const clientId = entry.clientId ?? entry.project?.clientId;
        const clientName = entry.clientId
          ? entry.client?.name
          : entry.project?.client?.name;

        if (!clientId || !clientName) continue;
        if (accessibleIds !== null && !accessibleIds.includes(clientId))
          continue;

        let summary = clientSummary.get(clientId);
        if (!summary) {
          summary = {
            client: { id: clientId, name: clientName },
            entries: [],
            totalHours: 0,
            registeredHours: 0,
            totalAmount: 0,
            projects: new Map(),
          };
          clientSummary.set(clientId, summary);
        }
        summary.entries.push(entry);

        const hours = parseFloat(entry.hours || "0");
        const rate = entry.billableRate ? parseFloat(entry.billableRate) : 0;
        const amount = lineMoney(hours, rate);

        summary.registeredHours += parseFloat(entry.registeredHours || "0");
        summary.totalHours += hours;
        summary.totalAmount += amount;

        // Track per project
        if (entry.projectId && entry.project) {
          const projectKey = entry.projectId;
          let projectSummary = summary.projects.get(projectKey);
          if (!projectSummary) {
            projectSummary = { name: entry.project.name, hours: 0, amount: 0 };
            summary.projects.set(projectKey, projectSummary);
          }
          projectSummary.hours += hours;
          projectSummary.amount += amount;
        }
      }

      // Convert to array format
      return Array.from(clientSummary.values()).map((summary) => ({
        client: summary.client,
        entryCount: summary.entries.length,
        totalHours: roundMoney(summary.totalHours),
        registeredHours: roundMoney(summary.registeredHours),
        totalAmount: roundMoney(summary.totalAmount),
        /** Timer uden timepris; de står til 0 i beløbet. */
        hoursWithoutRate: sumHoursWithoutRate(summary.entries),
        projects: Array.from(summary.projects.entries()).map(([id, data]) => ({
          id,
          ...data,
          hours: roundMoney(data.hours),
          amount: roundMoney(data.amount),
        })),
        entryIds: summary.entries.map((e) => e.id),
      }));
    },
  ),

  // "Fakturér nu" (#89): kunder med nok ufaktureret tid og lang tid siden
  // sidste faktura. Afviste (snoozede) kunder er filtreret fra.
  nudgeCandidates: moduleWriteProcedure("invoices")
    .input(
      z
        .object({
          clientId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(10).default(1),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return loadInvoiceNudges(
        ctx.db,
        { userId: ctx.session.user.id, orgId: ctx.orgId },
        { clientId: input?.clientId, limit: input?.limit ?? 1 },
      );
    }),

  // Samme udvalg som forhåndsvisningen nedenfor, linje for linje. En læsning:
  // udløbne konti og læse-roller må også se den (MCP preview_invoice).
  previewLines: moduleReadProcedure("invoices")
    .input(
      z.object({
        clientId: z.string().uuid(),
        period: z.enum(INVOICE_PREVIEW_PERIODS).default("all"),
      }),
    )
    .query(async ({ ctx, input }) => {
      const preview = await loadInvoicePreview(
        ctx.db,
        { userId: ctx.session.user.id, orgId: ctx.orgId },
        input,
      );
      if (!preview) throw Errors.clientNotFound();
      const lines = await loadInvoicePreviewLines(
        ctx.db,
        input.clientId,
        preview.entryIds,
      );
      return {
        clientName: preview.clientName,
        timeEntryIds: preview.entryIds,
        ...lines,
      };
    }),

  // "Fakturér nu" (#89): forhåndsvisning af periodens ufakturerede tid for
  // én kunde, grupperet pr. projekt. entryIds sendes uændret videre til
  // generateFromTimeEntries.
  previewFromTimeEntries: moduleWriteProcedure("invoices")
    .input(
      z.object({
        clientId: z.string().uuid(),
        period: z.enum(INVOICE_PREVIEW_PERIODS).default("all"),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertClientAccess(
        ctx.db,
        ctx.session.user.id,
        ctx.orgId,
        input.clientId,
      );
      const preview = await loadInvoicePreview(
        ctx.db,
        { userId: ctx.session.user.id, orgId: ctx.orgId },
        input,
      );
      if (!preview) throw Errors.clientNotFound();
      return preview;
    }),

  // Generate invoice from selected time entries
  generateFromTimeEntries: moduleWriteProcedure("invoices")
    .input(
      z.object({
        clientId: z.string().uuid(),
        timeEntryIds: z.array(z.string().uuid()).min(1),
        notes: z.string().optional(),
        dueDate: z.string().optional(),
        // Måling (#89): hvorfra kladden blev lavet — kun til product_events.
        origin: z
          .enum(["invoice_nudge", "client_page", "dashboard", "invoices_page"])
          .optional(),
        // Sættes af web's interaktive veje ("Generér faktura" i
        // GenerateFromTimeEntriesModal og "Fakturér nu" i InvoiceNowDialog),
        // der selv viser vejen til virksomhedsoplysningerne. Desktop og mobil
        // (extension.invoices.createDraft), REST v1 og MCP lavede den første
        // kladde uden profil før kravet og sender ikke flaget. Det er en
        // konvention, ikke en garanti: flaget kan kun gøre reglen strengere.
        requireCompanyProfile: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Verify client belongs to user/org
      const client = await ctx.db.query.clients.findFirst({
        where: and(
          eq(clients.id, input.clientId),
          eq(clients.isDemoData, false),
          ctx.orgId
            ? eq(clients.organizationId, ctx.orgId)
            : eq(clients.userId, userId),
        ),
      });

      if (!client) {
        throw Errors.clientNotFound();
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, client.id);

      // Get the time entries and verify they belong to this user/org and
      // client. Billed or prepaid time would be charged twice, and time marked
      // non-billable was never to be charged, so one such id rejects them all.
      // En kladde til kunde A må aldrig få poster fra kunde B.
      const invoiceable = await findInvoiceableEntries(
        ctx.db,
        { userId, orgId: ctx.orgId, clientId: input.clientId },
        input.timeEntryIds,
      );
      if (!invoiceable) throw Errors.timeEntriesNotFound();
      const projectDefaults = singleProjectDefaults(
        invoiceable,
        input.clientId,
      );
      const entries = await withInvoiceHours(ctx.db, client, invoiceable);

      // Én fakturalinje pr. post (som tilbagevendende fakturaer): så holder
      // invarianten "faktureret ⟺ har en linje", linje-editoren starter med
      // posterne, og beløbet er summen af de afrundede linjer.
      const invoiceLineRows = entryInvoiceLines(entries);

      // Calculate total amount
      const totalAmount = sumMoney(invoiceLineRows.map((l) => l.amount));
      const lineItems: Array<{
        description: string;
        hours: number;
        rate: number;
        amount: number;
        date: Date;
        projectName?: string;
        missingRate: boolean;
      }> = [];

      for (const entry of entries) {
        const hours = parseFloat(entry.hours || "0");
        const rate = entry.billableRate ? parseFloat(entry.billableRate) : 0;
        const amount = lineMoney(hours, rate);

        lineItems.push({
          description: entry.description || "Tidsregistrering",
          hours,
          rate,
          amount,
          date: entry.date,
          projectName: entry.project?.name,
          missingRate: hasMissingRate(entry),
        });
      }

      // Check if this is the user's/org's first invoice
      const existingInvoices = await ctx.db.query.invoices.findMany({
        where: ctx.orgId
          ? eq(invoices.organizationId, ctx.orgId)
          : eq(invoices.userId, userId),
        limit: 1,
      });
      const isFirstInvoice = existingInvoices.length === 0;
      // Samme krav som invoices.create: den første faktura skal have
      // afsenderoplysninger. Den tomme fakturaliste gør "Fakturér ufaktureret
      // tid" til den primære vej, så kravet gælder her, når web beder om det.
      if (isFirstInvoice && input.requireCompanyProfile) {
        await assertCompanyProfileForFirstInvoice(ctx.db, userId, ctx.orgId);
      }

      // Create invoice with transaction
      const created = await ctx.db.transaction(async (tx) => {
        // Genereres altid som kladde — nummer tildeles ved udstedelse (#196)
        const invoiceNumber = draftInvoiceNumber(
          await getOrgLanguage(tx, ctx.orgId, userId),
        );

        const issueDate = entryDateFromStr(copenhagenToday());
        const dueDate = await resolveDueDate(
          tx,
          { userId, orgId: ctx.orgId },
          {
            dueDate: input.dueDate,
            from: issueDate,
            clientTerms: projectOrClientTerms(
              projectDefaults,
              client.paymentTermsDays,
            ),
          },
        );

        // Build notes with line items. Tal og beløb i sprogets format og
        // organisationens valuta ("2,5 t × 850 kr", "2.5 h × 850 EUR"). Uden
        // timepris kun timerne: prisen sættes på linjen, og noterne følger ikke med.
        const locale = activeLocale();
        const money = (n: number) =>
          formatCurrency(n, { locale, decimals: Number.isInteger(n) ? 0 : 2 });
        const formattedLineItems = lineItems
          .map((item) =>
            st(
              item.missingRate
                ? "invoices.specLineNoPrice"
                : "invoices.specLine",
              {
                date: item.date.toLocaleDateString(toIntlLocale(locale), {
                  timeZone: "Europe/Copenhagen",
                }),
                project: item.projectName || st("invoices.directTime"),
                description: item.description,
                hours: item.hours.toLocaleString(toIntlLocale(locale), {
                  maximumFractionDigits: 2,
                }),
                rate: money(item.rate),
                amount: money(item.amount),
              },
            ),
          )
          .join("\n");

        const notes = invoiceNotesWithProjectDefault(
          input.notes,
          projectDefaults,
        );
        const fullNotes = notes
          ? `${notes}\n\n${st("invoices.specHeading")}\n${formattedLineItems}`
          : `${st("invoices.specHeading")}\n${formattedLineItems}`;

        // Create invoice
        const [invoice] = await tx
          .insert(invoices)
          .values({
            invoiceNumber,
            clientId: input.clientId,
            userId,
            organizationId: ctx.orgId,
            amount: totalAmount.toFixed(2),
            status: "draft",
            issueDate,
            dueDate,
            notes: fullNotes,
            vatTreatment: clientVatTreatmentSql(input.clientId),
          })
          .returning();

        // Mark time entries billed and link to invoice (entries were already
        // filtered to eligible ones above; the helper re-asserts the invariant).
        // Fik en samtidig kladde nogle af posterne først, rulles alt tilbage.
        // Rækkelåsene fra opdateringen holder timerne faste herfra.
        const marked = await markEntriesBilled(
          tx,
          entries.map((e) => e.id),
          invoice.id,
          ctx.orgId,
          userId,
          input.clientId,
        );
        if (marked !== entries.length) throw Errors.timeEntriesNotFound();
        await assertEntriesUnchanged(tx, invoiceable);
        const lines = await tx
          .insert(invoiceLines)
          .values(invoiceLineRows.map((l) => ({ ...l, invoiceId: invoice.id })))
          .returning();
        await markMissingPrices(tx, invoice.id);

        return { invoice, lines };
      });
      const result = created.invoice;

      if (isFirstInvoice) {
        await sendFirstInvoiceMilestone(
          ctx.db,
          { userId, orgId: ctx.orgId },
          {
            invoiceNumber: result.invoiceNumber,
            amount: totalAmount,
            clientName: client.name,
          },
        );
      }

      emitWebhookEvent({
        userId,
        orgId: ctx.orgId,
        eventType: "invoice.created",
        eventId: result.id,
        data: { invoice: result, lineItems, totalAmount },
        clientId: result.clientId,
      });

      trackEvent({
        userId,
        orgId: ctx.orgId,
        event: "invoice.created",
        metadata: {
          via: "time_entries",
          origin: input.origin ?? null,
          clientId: input.clientId,
          entryCount: entries.length,
        },
      });

      return {
        invoice: result,
        lineItems,
        totalAmount,
        /** Timer uden timepris; deres linjer står til 0. */
        hoursWithoutRate: sumHoursWithoutRate(entries),
        lines: created.lines,
      };
    }),

  // Kreditnota (#195): foerste-klasses objekt i samme nummerserie.
  // Fuld kreditering: negativt belob (aggregeringer netter automatisk),
  // negerede linjer, originalen udlignes, tidsposter frigives valgfrit.
  createCreditNote: moduleWriteProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        releaseTimeEntries: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const ownershipFilter = ctx.orgId
        ? eq(invoices.organizationId, ctx.orgId)
        : eq(invoices.userId, userId);

      const original = await ctx.db.query.invoices.findFirst({
        where: and(eq(invoices.id, input.invoiceId), ownershipFilter),
        with: { lines: true },
      });

      if (!original) {
        throw Errors.invoiceNotFound();
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, original.clientId);
      if (original.kind === "credit_note") {
        throw badRequest(
          await tr("serverErrors", "invoices.creditNoteNotCreditable"),
        );
      }
      if (original.status === "draft") {
        throw badRequest(
          await tr("serverErrors", "invoices.draftNotCreditable"),
        );
      }
      if (original.status === "deleted") {
        throw badRequest(
          await tr("serverErrors", "invoices.deletedNotCreditable"),
        );
      }

      const existingCredit = await ctx.db.query.invoices.findFirst({
        where: and(
          eq(invoices.relatedInvoiceId, original.id),
          eq(invoices.kind, "credit_note"),
        ),
        columns: { invoiceNumber: true },
      });
      if (existingCredit) {
        throw badRequest(
          await tr("serverErrors", "invoices.alreadyCredited", {
            number: existingCredit.invoiceNumber,
          }),
        );
      }

      const creditNote = await ctx.db.transaction(async (tx) => {
        // Row-lock originalen: serialiserer samtidige krediteringer af samme
        // faktura (TOCTOU) og giver friske notes/paidDate til udligningen.
        const [lockedOriginal] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.id, original.id), ownershipFilter))
          .for("update");
        if (!lockedOriginal) {
          throw Errors.invoiceNotFound();
        }
        const dup = await tx.query.invoices.findFirst({
          where: and(
            eq(invoices.relatedInvoiceId, original.id),
            eq(invoices.kind, "credit_note"),
          ),
          columns: { invoiceNumber: true },
        });
        if (dup) {
          throw badRequest(
            await tr("serverErrors", "invoices.alreadyCredited", {
              number: dup.invoiceNumber,
            }),
          );
        }

        const invoiceNumber = await computeNextInvoiceNumber(
          tx,
          userId,
          ctx.orgId,
        );
        const now = new Date();

        const [cn] = await tx
          .insert(invoices)
          .values({
            invoiceNumber,
            clientId: original.clientId,
            userId,
            organizationId: original.organizationId,
            // Negativt belob: SUM-baserede statistikker netter automatisk
            amount: (-Number.parseFloat(original.amount)).toFixed(2),
            status: "paid", // en kreditnota er udlignet ved udstedelse
            kind: "credit_note",
            relatedInvoiceId: original.id,
            // Krediterer med originalens moms (#1359), også hvis kunden
            // har skiftet momsbehandling siden.
            vatTreatment: original.vatTreatment,
            // Og med originalens skabelon (momssats, valuta): uden den gav
            // en faktura på en 0 %-skabelon en kreditnota med standard-
            // skabelonens 25 %.
            templateId: original.templateId,
            issuedVatRate: original.issuedVatRate,
            issuedCurrency: original.issuedCurrency,
            issuedVatRegistered: original.issuedVatRegistered,
            // Dansk dato som UTC-midnat — samme konvention som fakturaer (#649)
            issueDate: entryDateFromStr(copenhagenToday(now)),
            paidDate: now,
            notes: await tr("serverErrors", "invoices.creditNoteNotes", {
              number: original.invoiceNumber,
              date: original.issueDate.toLocaleDateString(
                toIntlLocale(activeLocale()),
                { timeZone: "Europe/Copenhagen" },
              ),
            }),
          })
          .returning();

        // Kopier linjer negeret (unitPrice + amount; antal bevares)
        const lines = original.lines ?? [];
        if (lines.length > 0) {
          await tx.insert(invoiceLines).values(
            lines.map((l) => ({
              invoiceId: cn.id,
              description: l.description,
              quantity: l.quantity,
              unitPrice: (-Number.parseFloat(l.unitPrice)).toFixed(2),
              amount: (-Number.parseFloat(l.amount)).toFixed(2),
              sortOrder: l.sortOrder,
              // Fast pris/a conto på en sag netter mod originalen, så
              // restbeløbet på sagen bliver rigtigt (jobs.invoicing).
              lineKind: l.lineKind,
              projectId: l.projectId,
            })),
          );
        }

        // Originalen udlignes — den forsvinder fra udestaende/forfaldne,
        // og faktura+kreditnota netter til 0 i omsaetningen.
        await tx
          .update(invoices)
          .set({
            status: "paid",
            paidDate: lockedOriginal.paidDate ?? now,
            notes: lockedOriginal.notes
              ? `${lockedOriginal.notes}\n\nUdlignet af kreditnota ${invoiceNumber}`
              : `Udlignet af kreditnota ${invoiceNumber}`,
            updatedAt: now,
          })
          .where(eq(invoices.id, original.id));

        // Frigiv tidsposterne saa de kan faktureres igen
        if (input.releaseTimeEntries) {
          await tx
            .update(timeEntries)
            .set({ isBilled: false, invoiceId: null })
            .where(eq(timeEntries.invoiceId, original.id));
        }

        return cn;
      });

      await afterCommit(ctx, (db) => {
        emitWebhookEvent({
          userId,
          orgId: ctx.orgId,
          eventType: "invoice.created",
          eventId: creditNote.id,
          data: {
            invoice: creditNote,
            creditNoteFor: original.invoiceNumber,
          },
          clientId: creditNote.clientId,
        });

        if (ctx.orgId) {
          void logOrgAudit(db, ctx.orgId, userId, "credit_note_created", {
            metadata: { originalInvoiceId: input.invoiceId },
          });
        }
      });

      return creditNote;
    }),

  // Nummerserie-tjek (#196): dokumentér evt. huller i den fortløbende
  // serie (arv fra den gamle adfærd hvor kladder forbrugte numre). Slettede
  // fakturaer beholder deres nummer og tæller som brugt — serien er intakt.
  numberSeriesAudit: moduleReadProcedure("invoices").query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const rows = await ctx.db.query.invoices.findMany({
      where: ctx.orgId
        ? eq(invoices.organizationId, ctx.orgId)
        : eq(invoices.userId, userId),
      columns: { invoiceNumber: true },
    });

    const nums = rows
      .filter((r) => !isDraftInvoiceNumber(r.invoiceNumber))
      .map((r) => {
        const m = r.invoiceNumber.match(/(\d+)$/);
        return m ? Number.parseInt(m[1], 10) : null;
      })
      .filter((n): n is number => n !== null);

    if (nums.length === 0) {
      return { total: 0, min: null, max: null, gaps: [], gapCount: 0 };
    }

    const seen = new Set(nums);
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const range = max - min + 1;
    const gapCount = range - seen.size;

    // Bizarre serier (fx årstal-numre) kan spænde enormt — rapportér kun
    // antallet, ikke listen, når rangen er urimelig stor.
    const gaps: number[] = [];
    if (range <= 100_000) {
      for (let i = min; i <= max && gaps.length < 50; i++) {
        if (!seen.has(i)) gaps.push(i);
      }
    }

    return { total: nums.length, min, max, gaps, gapCount };
  }),

  sendPreview: moduleReadProcedure("invoices")
    .input(
      z.object({
        id: z.string().uuid(),
        /** Sent by Billy or Dinero, so show the due date the export gives. */
        viaProvider: z.boolean().optional(),
        paymentTermsDays: z.number().int().min(0).max(365).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const data = await buildInvoicePdfProps({
        invoiceId: input.id,
        userId: ctx.session.user.id,
        orgId: ctx.orgId,
      });
      if (!data) throw Errors.invoiceNotFound();
      await assertClientAccess(
        ctx.db,
        ctx.session.user.id,
        ctx.orgId,
        data.invoice.clientId,
      );

      const { invoice, client, pdfProps } = data;
      // En kladde udstedes ved afsendelsen, så vis datoen, den får dér.
      const dates = invoice.status === "draft" ? issuedDates(invoice) : invoice;
      // Samme beløb og valuta som PDF'en, der sendes.
      const totals = invoicePdfTotals(pdfProps);
      const review = invoiceSendReview(data, client.email ?? "");
      return {
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        clientName: client.name,
        email: client.email,
        lineCount: review.lineCount,
        // Dialogen beder om priserne, før der kan sendes.
        missingPriceLines: await loadMissingPriceLines(ctx.db, invoice.id),
        // Billy/Dinero har måske allerede mailet fakturaen: dialogen afviser
        // afsendelse, til brugeren har tjekket regnskabsprogrammet.
        uncertainProviderEmail: await findUncertainProviderEmail(
          ctx.db,
          invoice,
        ),
        total: totals.total,
        // Etiketten "inkl. moms" følger samme flag som PDF'ens momslinje
        showVat: totals.showVat,
        currency: totals.currency,
        dueDate:
          input.viaProvider || input.paymentTermsDays !== undefined
            ? toLocalDateStr(
                addDays(
                  dates.issueDate,
                  exportTermsDays(dates, input.paymentTermsDays),
                ),
              )
            : dates.dueDate,
      };
    }),

  /**
   * Om Billy/Dinero har mailet fakturaen fra TimeTrack: "sent", "uncertain"
   * (svaret udeblev, mailen kan være sendt) eller "available".
   */
  providerEmailState: moduleReadProcedure("invoices")
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const invoice = await findAccessibleInvoice(ctx, input.id);
      return getProviderEmailStates(ctx.db, invoice);
    }),

  /**
   * Brugeren har tjekket regnskabsprogrammet efter et usikkert mailresultat:
   * `wasSent` true = mailen er sendt, false = den er ikke sendt, og
   * fakturaen kan sendes igen.
   */
  resolveProviderEmail: moduleWriteProcedure("invoices")
    .input(
      z.object({
        id: z.string().uuid(),
        provider: z.enum(["billy", "dinero"]),
        wasSent: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const invoice = await findAccessibleInvoice(ctx, input.id);
      const resolved = await resolveUncertainProviderEmail(
        ctx.db,
        input.provider,
        invoice,
        input.wasSent,
      );
      return { resolved };
    }),

  // Send invoice email to client
  sendEmail: moduleWriteProcedure("invoices")
    .input(
      z.object({
        id: z.string().uuid(),
        expectedRecipient: z.string().optional(),
        /**
         * Send til en anden adresse end kundens registrerede (som web's
         * send-dialog, REST /api/invoices/<id>/send). Udeladt = kundens mail.
         */
        recipientEmail: z
          .string()
          .trim()
          .max(320)
          .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, {
            error: () => st("zod.invalidEmailAddress"),
          })
          .optional(),
        /**
         * Det SendInvoiceDialog viste brugeren. Serveren regner det igen lige
         * før afsendelse og afviser, hvis fakturaen er ændret siden.
         */
        expectedInvoice: reviewedInvoiceSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // En valgfri modtager følger REST-rutens afsendelsesloft pr. org
      // (ellers pr. bruger), så en anden adresse ikke kan bruges til masseudsendelse.
      if (input.recipientEmail !== undefined) {
        const limit = await rateLimiter.check(
          ctx.orgId
            ? `org:${ctx.orgId}:invoiceSend`
            : userRateLimitKey(userId, "invoiceSend"),
          "invoiceSend",
        );
        if (!limit.allowed) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: await tr("serverErrors", "api.tooManyRequestsLater"),
          });
        }
      }

      // Load invoice + PDF props via the shared helper so this path attaches
      // the same complete PDF (VAT, logo, bank info, lines) as the REST route.
      const pdfData = await buildInvoicePdfProps({
        invoiceId: input.id,
        userId,
        orgId: ctx.orgId ?? null,
      });

      if (!pdfData) {
        throw Errors.invoiceNotFound();
      }

      const { invoice, client, user, companyProfile, pdfProps } = pdfData;
      await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);

      if (
        input.expectedRecipient !== undefined &&
        input.expectedRecipient !== client.email
      ) {
        throw badRequest(await tr("serverErrors", "invoices.recipientChanged"));
      }

      const recipient = input.recipientEmail ?? client.email;
      if (!recipient) {
        throw badRequest(await tr("serverErrors", "invoices.clientHasNoEmail"));
      }

      const blocker = await invoiceSendBlocker(
        ctx.db,
        pdfData,
        recipient,
        input.expectedInvoice,
      );
      if (blocker) throw conflict(await tr("serverErrors", blocker));
      await assertPricesSet(ctx.db, invoice.id, invoice);

      if (isDraftInvoiceNumber(invoice.invoiceNumber)) {
        invoice.invoiceNumber = await ctx.db.transaction((tx) =>
          ensureRealInvoiceNumber(tx, invoice, userId, ctx.orgId),
        );
        pdfProps.invoice.invoiceNumber = invoice.invoiceNumber;
      }
      // Kladden udstedes nu: PDF'en viser de værdier, der gemmes nedenfor.
      const issued =
        invoice.status === "draft"
          ? await issuedValues(ctx.db, invoice, userId)
          : null;
      if (issued) {
        Object.assign(invoice, issued);
        Object.assign(pdfProps.invoice, issued);
      }

      const pdfBuffer = await renderInvoicePdfBuffer(pdfProps);

      // Send email — sender identity prefers the org's company profile so the
      // client sees a consistent company (matching the PDF) regardless of
      // which team member sends it.
      const totals = invoicePdfTotals(pdfProps);
      await sendInvoiceEmail({
        currency: totals.currency,
        to: recipient,
        organizationId: invoice.organizationId,
        clientName: client.name,
        invoiceNumber: invoice.invoiceNumber,
        amount: totals.total.toFixed(2),
        dueDate:
          invoice.dueDate?.toISOString() || invoice.issueDate.toISOString(),
        senderName: companyProfile?.name || user.name,
        senderEmail: companyProfile?.email || user.email,
        notes: invoice.notes,
        userId,
        invoiceId: invoice.id,
        clientId: client.id,
        attachments: [
          {
            filename: `Faktura_${invoice.invoiceNumber}.pdf`,
            content: pdfBuffer,
          },
        ],
      });

      // Update invoice status to "sent" if it's still a draft. The webhook
      // only fires on this draft->sent transition — a resend of an already
      // sent/paid invoice must not re-announce (or misreport) its status.
      if (invoice.status === "draft") {
        await ctx.db
          .update(invoices)
          .set({ status: "sent", ...issued, updatedAt: new Date() })
          .where(eq(invoices.id, input.id));

        emitWebhookEvent({
          userId,
          orgId: ctx.orgId,
          eventType: "invoice.sent",
          eventId: invoice.id,
          data: {
            invoice: { ...invoice, status: "sent" },
            sentTo: recipient,
          },
          clientId: invoice.clientId,
        });

        trackEvent({
          userId,
          orgId: ctx.orgId,
          event: "invoice.sent",
        });

        if (ctx.orgId) {
          void logOrgAudit(
            ctx.db,
            ctx.orgId,
            userId,
            "invoice_status_changed",
            {
              metadata: { invoiceId: input.id, to: "sent" },
            },
          );
        }
      }

      return { success: true, invoiceDueDate: invoice.dueDate };
    }),

  // Transition invoice to a new status (uses state machine validation)
  transition: moduleWriteProcedure("invoices")
    .input(
      z.object({
        id: z.string().uuid(),
        newStatus: z.enum(["draft", "sent", "paid", "overdue", "deleted"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const invoice = await findAccessibleInvoice(ctx, input.id);

      const currentStatus = invoice.status as InvoiceStatus;
      const newStatus = input.newStatus as InvoiceStatus;

      // No change needed
      if (currentStatus === newStatus) {
        return invoice;
      }

      // Validate transition
      if (!canTransition(currentStatus, newStatus)) {
        throw badRequest(getTransitionError(currentStatus, newStatus));
      }

      // Prepare update data
      const updateData: Record<string, unknown> = {
        status: newStatus,
        updatedAt: new Date(),
      };

      // Auto-set paidDate when transitioning to paid
      if (newStatus === "paid" && !invoice.paidDate) {
        updateData.paidDate = new Date();
      }

      const updatedInvoice = await ctx.db.transaction(async (tx) => {
        // canTransition blev tjekket mod en laesning uden for transaktionen:
        // laas raekken og afvis hvis statussen er skiftet siden (#1110).
        const locked = await lockInvoiceStatus(tx, input.id, invoice.status);
        // Udstedelse via transition: tildel rigtigt nummer atomisk (#196)
        if (newStatus === "sent" && invoice.status === "draft") {
          await assertPricesSet(tx, input.id);
          await ensureRealInvoiceNumber(tx, locked, userId, ctx.orgId);
        }
        // Deleting via transition must release the invoice's time entries too
        // (same as delete()), or they stay billed against a dead invoice and
        // can never be re-invoiced.
        if (newStatus === "deleted") {
          await tx
            .update(timeEntries)
            .set({ isBilled: false, invoiceId: null })
            .where(eq(timeEntries.invoiceId, input.id));
        }

        const [row] = await tx
          .update(invoices)
          .set(updateData)
          .where(eq(invoices.id, input.id))
          .returning();
        return newStatus === "sent" && invoice.status === "draft"
          ? storeIssuedValues(tx, row, userId)
          : row;
      });

      const transitionEvent =
        newStatus === "paid"
          ? ("invoice.paid" as const)
          : newStatus === "sent"
            ? ("invoice.sent" as const)
            : newStatus === "overdue"
              ? ("invoice.overdue" as const)
              : null;
      if (transitionEvent) {
        emitWebhookEvent({
          userId,
          orgId: ctx.orgId,
          eventType: transitionEvent,
          eventId: updatedInvoice.id,
          data: { invoice: updatedInvoice, previousStatus: invoice.status },
          clientId: updatedInvoice.clientId,
        });
      }

      return updatedInvoice;
    }),

  // ========== Manglende priser ==========

  /** Linjer, der mangler en pris. Tom liste = fakturaen må sendes. */
  missingPrices: moduleReadProcedure("invoices")
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const invoice = await findAccessibleInvoice(ctx, input.id);
      return { lines: await loadMissingPriceLines(ctx.db, invoice.id) };
    }),

  /** Angiv priserne, eller bekræft at en linje skal koste 0. */
  setMissingPrices: moduleWriteProcedure("invoices")
    .input(
      z.object({
        id: z.string().uuid(),
        lines: z
          .array(
            z
              .object({
                lineId: z.string().uuid().optional(),
                timeEntryId: z.string().uuid().optional(),
                unitPrice: monetaryAmount
                  .refine((price) => /^\d+(\.\d+)?$/.test(price), {
                    error: () => st("zod.priceOrConfirmZero"),
                  })
                  .optional(),
                confirmZero: z.literal(true).optional(),
              })
              .refine(
                (line) =>
                  !!(line.lineId || line.timeEntryId) &&
                  (line.unitPrice === undefined) !==
                    (line.confirmZero === undefined),
                { error: () => st("zod.priceOrConfirmZero") },
              ),
          )
          .min(1)
          .max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const invoice = await findAccessibleInvoice(ctx, input.id);
      return ctx.db.transaction((tx) =>
        setMissingPrices(tx, invoice.id, input.lines),
      );
    }),

  // ========== Invoice Lines CRUD ==========

  // Get invoice lines for an invoice
  getLines: moduleReadProcedure("invoices")
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await findAccessibleInvoice(ctx, input.invoiceId);

      const lines = await ctx.db.query.invoiceLines.findMany({
        where: eq(invoiceLines.invoiceId, input.invoiceId),
        orderBy: [invoiceLines.sortOrder],
      });

      return lines;
    }),

  // Linjer for mange fakturaer i ét kald (desktop-listen). Svar: fakturaens
  // id → linjer i sortOrder. Fakturaer uden for brugerens/org'ens findes
  // ikke i svaret; en faktura uden linjer giver en tom liste.
  linesByInvoice: moduleReadProcedure("invoices")
    .input(z.object({ ids: z.array(z.string().uuid()).max(500) }))
    .query(async ({ ctx, input }) => {
      const result: Record<string, (typeof invoiceLines.$inferSelect)[]> = {};
      if (input.ids.length === 0) return result;
      // Samme per-medlem klientadgang som `list` (#186).
      const accessibleIds = ctx.orgId
        ? await getAccessibleClientIds(ctx.db, ctx.session.user.id, ctx.orgId)
        : null;
      if (accessibleIds !== null && accessibleIds.length === 0) return result;
      const owned = await ctx.db.query.invoices.findMany({
        where: and(
          inArray(invoices.id, input.ids),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, ctx.session.user.id),
          accessibleIds !== null
            ? inArray(invoices.clientId, accessibleIds)
            : undefined,
        ),
        columns: { id: true },
      });
      if (owned.length === 0) return result;
      for (const inv of owned) result[inv.id] = [];
      const lines = await ctx.db.query.invoiceLines.findMany({
        where: inArray(
          invoiceLines.invoiceId,
          owned.map((i) => i.id),
        ),
        orderBy: [invoiceLines.sortOrder],
      });
      for (const line of lines) result[line.invoiceId].push(line);
      return result;
    }),

  // Create invoice line. The invoice's due date does not follow its lines, so
  // every change of a line answers with it (`invoiceDueDate`).
  createLine: moduleWriteProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        description: z
          .string()
          .min(1, { error: () => st("zod.descriptionRequired") }),
        quantity: z.string().default("1"),
        unitPrice: z.string(),
        /** Ignoreres: beløbet er antal × pris og regnes på serveren. */
        amount: z.string().optional(),
        timeEntryId: z.string().uuid().optional(),
        taskId: z.string().uuid().optional(),
        sortOrder: z.number().default(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const invoice = await findAccessibleInvoice(ctx, input.invoiceId);

      // Only allow editing draft invoices
      if (invoice.status !== "draft") {
        throw badRequest(
          await tr("serverErrors", "invoices.draftOnlyAddLines"),
        );
      }

      const numbers = await requireLineAmount(input);
      const line = await ctx.db.transaction(async (tx) => {
        // Kladden kan være udstedt, siden den blev læst ovenfor (#1110)
        const locked = await lockInvoiceStatus(tx, input.invoiceId, "draft");
        // If the line links a time entry, mark it billed (tenant-scoped; throws
        // if it's ineligible or another tenant's).
        if (input.timeEntryId) {
          const n = await markEntriesBilled(
            tx,
            [input.timeEntryId],
            input.invoiceId,
            ctx.orgId,
            userId,
            invoice.clientId,
          );
          if (n === 0) {
            throw badRequest(
              await tr("serverErrors", "invoices.timeEntryNotFound"),
            );
          }
        }

        const [inserted] = await tx
          .insert(invoiceLines)
          .values({
            invoiceId: input.invoiceId,
            description: input.description,
            ...numbers,
            timeEntryId: input.timeEntryId || null,
            taskId: input.taskId || null,
            sortOrder: input.sortOrder,
          })
          .returning();
        await markMissingPrices(tx, input.invoiceId);
        await recalcInvoiceTotal(tx, input.invoiceId);
        return { ...inserted, invoiceDueDate: locked.dueDate };
      });

      return line;
    }),

  // Update invoice line
  updateLine: moduleWriteProcedure("invoices")
    .input(
      z.object({
        id: z.string().uuid(),
        description: z.string().min(1).optional(),
        quantity: z.string().optional(),
        unitPrice: z.string().optional(),
        amount: z.string().optional(),
        sortOrder: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Get line with invoice to verify ownership
      const line = await ctx.db.query.invoiceLines.findFirst({
        where: eq(invoiceLines.id, input.id),
      });

      if (!line) {
        throw badRequest(await tr("serverErrors", "invoices.lineNotFound"));
      }

      const invoice = await findAccessibleInvoice(ctx, line.invoiceId);

      // Only allow editing draft invoices
      if (invoice.status !== "draft") {
        throw badRequest(
          await tr("serverErrors", "invoices.draftOnlyEditLines"),
        );
      }

      const updateData: Record<string, unknown> = {};
      if (input.description !== undefined)
        updateData.description = input.description;
      if (input.sortOrder !== undefined) updateData.sortOrder = input.sortOrder;

      const updatedLine = await ctx.db.transaction(async (tx) => {
        // Kladden kan være udstedt, siden den blev læst ovenfor (#1110)
        const locked = await lockInvoiceStatus(tx, line.invoiceId, "draft");
        const invoiceDueDate = locked.dueDate;
        const current = await tx.query.invoiceLines.findFirst({
          where: eq(invoiceLines.id, input.id),
        });
        if (!current) {
          throw badRequest(await tr("serverErrors", "invoices.lineNotFound"));
        }
        const pricing =
          input.quantity !== undefined || input.unitPrice !== undefined;
        if (pricing) {
          Object.assign(
            updateData,
            await requireLineAmount({
              quantity: input.quantity ?? current.quantity,
              unitPrice: input.unitPrice ?? current.unitPrice,
            }),
          );
        } else if (
          input.amount !== undefined &&
          Number(input.amount) !== Number(current.amount)
        ) {
          throw badRequest(
            await tr("serverErrors", "invoices.lineAmountCalculated"),
          );
        }
        if (Object.keys(updateData).length === 0) {
          return { ...current, invoiceDueDate };
        }
        const [updated] = await tx
          .update(invoiceLines)
          .set(updateData)
          .where(eq(invoiceLines.id, input.id))
          .returning();
        if (pricing) {
          await markMissingPrices(tx, line.invoiceId);
          await recalcInvoiceTotal(tx, line.invoiceId);
        }
        return { ...updated, invoiceDueDate };
      });

      return updatedLine;
    }),

  // Delete invoice line
  deleteLine: moduleWriteProcedure("invoices")
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Get line with invoice to verify ownership
      const line = await ctx.db.query.invoiceLines.findFirst({
        where: eq(invoiceLines.id, input.id),
      });

      if (!line) {
        throw badRequest(await tr("serverErrors", "invoices.lineNotFound"));
      }

      const invoice = await findAccessibleInvoice(ctx, line.invoiceId);

      // Only allow editing draft invoices
      if (invoice.status !== "draft") {
        throw badRequest(
          await tr("serverErrors", "invoices.draftOnlyDeleteLines"),
        );
      }

      const invoiceDueDate = await ctx.db.transaction(async (tx) => {
        // Kladden kan være udstedt, siden den blev læst ovenfor (#1110)
        const locked = await lockInvoiceStatus(tx, line.invoiceId, "draft");
        // Release the line's time entry so it can be re-invoiced.
        if (line.timeEntryId) {
          await releaseEntries(tx, [line.timeEntryId]);
        }
        await releaseJobItems(tx, [line]);
        await tx.delete(invoiceLines).where(eq(invoiceLines.id, input.id));
        await recalcInvoiceTotal(tx, line.invoiceId);
        return locked.dueDate;
      });

      return { success: true, invoiceDueDate };
    }),

  // Bulk update invoice lines (for reordering)
  updateLinesOrder: moduleWriteProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        lines: z.array(
          z.object({
            id: z.string().uuid(),
            sortOrder: z.number(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const invoice = await findAccessibleInvoice(ctx, input.invoiceId);

      // Only allow editing draft invoices
      if (invoice.status !== "draft") {
        throw badRequest(await tr("serverErrors", "invoices.draftOnlyReorder"));
      }

      // Update each line's sort order — scope to invoiceId so an attacker
      // cannot pass another invoice's line ids and mutate their ordering.
      await ctx.db.transaction(async (tx) => {
        // Kladden kan være udstedt, siden den blev læst ovenfor (#1110)
        await lockInvoiceStatus(tx, input.invoiceId, "draft");
        for (const line of input.lines) {
          await tx
            .update(invoiceLines)
            .set({ sortOrder: line.sortOrder })
            .where(
              and(
                eq(invoiceLines.id, line.id),
                eq(invoiceLines.invoiceId, input.invoiceId),
              ),
            );
        }
      });

      return { success: true };
    }),

  // Save all lines for an invoice (bulk upsert)
  saveLines: moduleWriteProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        lines: z.array(
          z.object({
            id: z.string().optional(),
            description: z.string().min(1),
            quantity: z.string(),
            unitPrice: z.string(),
            /** Ignoreres: beløbet er antal × pris og regnes på serveren. */
            amount: z.string().optional(),
            timeEntryId: z.string().uuid().optional().nullable(),
            sortOrder: z.number(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const invoice = await findAccessibleInvoice(ctx, input.invoiceId);

      // Only allow editing draft invoices
      if (invoice.status !== "draft") {
        throw badRequest(
          await tr("serverErrors", "invoices.draftOnlyEditLines"),
        );
      }

      const lines = await Promise.all(
        input.lines.map(async (line) => ({
          ...line,
          ...(await requireLineAmount(line)),
        })),
      );

      const invoiceDueDate = await ctx.db.transaction(async (tx) => {
        // Kladden kan være udstedt, siden den blev læst ovenfor (#1110)
        const locked = await lockInvoiceStatus(tx, input.invoiceId, "draft");
        // Get existing lines
        const existingLines = await tx.query.invoiceLines.findMany({
          where: eq(invoiceLines.invoiceId, input.invoiceId),
        });

        const existingIds = new Set(existingLines.map((l) => l.id));
        const newIds = new Set(
          lines
            .filter((l) => l.id && !l.id.startsWith("temp-"))
            .map((l) => l.id),
        );

        // Delete lines that are no longer present — release their time entries
        // so they're invoiceable again (cf. deleteLine).
        for (const existingLine of existingLines) {
          if (!newIds.has(existingLine.id)) {
            if (existingLine.timeEntryId) {
              await releaseEntries(tx, [existingLine.timeEntryId]);
            }
            await releaseJobItems(tx, [existingLine]);
            await tx
              .delete(invoiceLines)
              .where(eq(invoiceLines.id, existingLine.id));
          }
        }

        // Update or insert lines
        for (const line of lines) {
          if (line.id && existingIds.has(line.id)) {
            // Update existing line
            await tx
              .update(invoiceLines)
              .set({
                description: line.description,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                amount: line.amount,
                sortOrder: line.sortOrder,
              })
              .where(eq(invoiceLines.id, line.id));
          } else {
            // Insert new line — mark a linked time entry billed (tenant-scoped)
            // so it can't be invoiced twice (cf. createLine).
            if (line.timeEntryId) {
              const n = await markEntriesBilled(
                tx,
                [line.timeEntryId],
                input.invoiceId,
                ctx.orgId,
                userId,
                invoice.clientId,
              );
              if (n === 0) {
                throw badRequest(
                  await tr("serverErrors", "invoices.timeEntryNotFound"),
                );
              }
            }
            await tx.insert(invoiceLines).values({
              invoiceId: input.invoiceId,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              amount: line.amount,
              timeEntryId: line.timeEntryId || null,
              sortOrder: line.sortOrder,
            });
          }
        }

        await markMissingPrices(tx, input.invoiceId);

        // Update invoice total from lines — sumMoney rounds consistently
        // so stored total matches the visible sum of lines.
        const totalAmount = sumMoney(lines.map((l) => l.amount));

        await tx
          .update(invoices)
          .set({
            amount: totalAmount.toFixed(2),
            updatedAt: new Date(),
          })
          .where(eq(invoices.id, input.invoiceId));
        return locked.dueDate;
      });

      return { success: true, invoiceDueDate };
    }),
});
