import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { tr } from "@/i18n/server-text";
import { syncT } from "@/i18n/sync-text";
import { resolvePrimaryOrgId } from "@/lib/auth/active-org";
import {
  convertClipsToHours,
  parseDanishDate,
  parseDanishNumber,
  parseEffihubCSV,
  sanitizeString,
  stripHtmlTags,
} from "@/lib/csv-parser";
import { type db as DbClient, withReservedConnection } from "@/lib/db";
import {
  apiKeys,
  calendarConnections,
  clients,
  dineroOAuthPending,
  emailIntegrations,
  integrationSyncLogs,
  invoices,
  outgoingWebhooks,
  prepaidPackages,
  prepaidUsage,
  projects,
  tasks,
  timeEntries,
  users,
  webhookDeliveries,
} from "@/lib/db/schema";
import { parseVatTreatment } from "@/lib/einvoice/model";
import { toLocalDateStr } from "@/lib/format";
import { parseClockifyCSV } from "@/lib/import-parsers/clockify";
import {
  type DateFormat,
  detectDateFormat,
} from "@/lib/import-parsers/date-parser";
import {
  effihubClients,
  effihubOtherNames,
  matchesBillingFilter,
  parseEffihubFiles,
  parseEffihubTimeRow,
} from "@/lib/import-parsers/effihub";
import { parseHarvestCSV } from "@/lib/import-parsers/harvest";
import { parseTodoistCSV } from "@/lib/import-parsers/todoist";
import { parseTogglCSV } from "@/lib/import-parsers/toggl";
import { parseTrelloJSON } from "@/lib/import-parsers/trello";
import {
  byName,
  type CreatedImportClients,
  clientCapacity,
  createImportClients,
  type ImportCandidate,
  type ImportScope,
  type MatchOptions,
  previewImportClients,
} from "@/lib/imports/client-capacity";
import { groupByClient, type ImportClient } from "@/lib/imports/client-groups";
import {
  type ConnectionResult,
  IntegrationAuthError,
  isRateLimited,
  responseFields,
} from "@/lib/integrations/base";
import {
  BillyIntegration,
  type BillyInvoice,
  billyAmounts,
  convertToBillyContact,
} from "@/lib/integrations/billy";
import {
  CONNECTION_OPERATION,
  connectionsNeedingAction,
  recordConnectionState,
} from "@/lib/integrations/connection-state";
import {
  type CvrLookupErrorKind,
  isCvrLookupError,
  lookupCVR,
  searchCVR,
  searchCVRMany,
} from "@/lib/integrations/cvr";
import {
  convertToDineroContact,
  DineroIntegration,
  type DineroInvoice,
  type DineroProductLine,
  dineroPaymentTerms,
  isDeletedDineroDraft,
  readDineroInvoice,
} from "@/lib/integrations/dinero";
import {
  DineroUnavailableError,
  disconnectDinero,
  forceRefreshDineroToken,
  getValidDineroToken,
  saveDineroConnection,
} from "@/lib/integrations/dinero-oauth";
import {
  convertToEconomicCustomer,
  type EconomicCustomer,
  EconomicIntegration,
  type EconomicInvoice,
  type EconomicInvoiceLine,
  economicAmounts,
} from "@/lib/integrations/economic";
import { disconnectEconomic } from "@/lib/integrations/economic-grant";
import { buildInvoicePdfProps } from "@/lib/invoice-pdf";
import { createDraftOnce } from "@/lib/invoices/create-draft";
import {
  deletedDraftKept,
  releaseDeletedDineroDraft,
} from "@/lib/invoices/dinero-deleted-draft";
import { isDraftInvoiceNumber } from "@/lib/invoices/draft-number";
import {
  findBookedEconomicInvoice,
  loadBookedEconomicInvoice,
} from "@/lib/invoices/economic-status";
import {
  followBookedInvoice,
  followMark,
  isFollowed,
  LINK_OPERATION,
  loadFollowedExports,
  logStaysDraft,
} from "@/lib/invoices/follow-export";
import { invoiceLabel } from "@/lib/invoices/invoice-label";
import { markInvoicePaid } from "@/lib/invoices/mark-paid";
import {
  assertPricesSet,
  loadMissingPriceLines,
} from "@/lib/invoices/missing-prices";
import { type ReadInvoice, readDueDate } from "@/lib/invoices/provider-check";
import {
  alreadyExported,
  bookDraft,
  checkDraft,
  countRemovedDrafts,
  type ExportPlan,
  type ForeignClient,
  findCreditedExport,
  followsOriginal,
  foreignClient,
  isExportedTo,
  joinNotes,
  negated,
  originalPlace,
  pickVatOption,
  placeNote,
  placesLikeOriginal,
  planExport,
  withCreditedTime,
} from "@/lib/invoices/provider-export";
import {
  findUncertainProviderEmail,
  getProviderEmailState,
  type InvoiceProvider,
  isProviderNotFound,
  ProviderEmailUncertainError,
  type ProviderLogInvoice,
  saveExportedDueDate,
  sendProviderInvoiceEmail,
} from "@/lib/invoices/provider-export-state";
import {
  creditedPlaces,
  fillLineTemplate,
  providerInvoiceLines,
} from "@/lib/invoices/provider-lines";
import {
  type ProviderLink,
  saveEconomicBookedNumber,
} from "@/lib/invoices/provider-link";
import {
  type AccountingProviderId,
  PROVIDER_NAMES,
  readVatChoices,
  type VatOption,
} from "@/lib/invoices/provider-vat";
import {
  billyVatOptions,
  dineroVatOptions,
  economicVatId,
  economicVatOptions,
  parseEconomicVatId,
} from "@/lib/invoices/provider-vat-options";
import {
  invoiceSendReview,
  matchesInvoiceReview,
  type ReviewedInvoice,
  reviewedInvoiceSchema,
} from "@/lib/invoices/send-review";
import { exportTermsDays } from "@/lib/invoices/terms-days";
import {
  DraftUncertainError,
  mayHaveSucceeded,
  sameNetAmount,
} from "@/lib/invoices/uncertain-export";
import {
  isSameVatNumber,
  SUPPLY_TYPES,
  type VatCase,
} from "@/lib/invoices/vat-case";
import { normalizeVatNumber } from "@/lib/org/region";
import { isPrepaidExpired } from "@/lib/prepaid/expiry";
import {
  addDaysToDateStr,
  copenhagenToday,
  entryDateFromStr,
  localDateToEntryDate,
  localWallClockAsCopenhagen,
} from "@/lib/time/copenhagen";
import { decrypt } from "@/lib/utils/encryption";
import { rateLimiter, userRateLimitKey } from "@/lib/utils/rate-limiter";
import { createRunSlots, RunSlotTimeoutError } from "@/lib/utils/run-slots";
import { badRequest, conflict, notFound } from "../errors";
import {
  moduleWriteNoSubProcedure,
  moduleWriteProcedure,
  orgAdminProcedure,
  protectedProcedure,
  resolveImportPlanTier,
  router,
  subscribedProcedure,
} from "../trpc";
import { accessibleClientsFilter, assertClientAccess } from "./clientAccess";

// Helper to log sync operations
async function logSync(
  db: typeof DbClient,
  userId: string,
  integrationType: string,
  operation: string,
  status: "success" | "error" | "partial",
  itemsProcessed: number,
  itemsFailed: number,
  errorMessage?: string,
  metadata?: Record<string, unknown>,
  // Invoice logs pass the invoice's own org, so they are found by the same
  // org-scoped lookups as the invoice (see provider-export-state.ts).
  invoiceOrganizationId?: string | null,
) {
  // Stempl org (#169): uden denne var org-rollup af sync-logs umulig —
  // resolves fra membership så de 13 call sites ikke skal ændres.
  const organizationId =
    invoiceOrganizationId === undefined
      ? await resolvePrimaryOrgId({ db, userId })
      : invoiceOrganizationId;
  await db.insert(integrationSyncLogs).values({
    userId,
    organizationId,
    integrationType,
    operation,
    status,
    itemsProcessed,
    itemsFailed,
    errorMessage: errorMessage || null,
    metadata: metadata || null,
  });
}

/** A database that is gone must not hide why the export failed. */
const logFailedExport = (...args: Parameters<typeof logSync>) =>
  logSync(...args).catch((error) => {
    console.error("[Invoice export] logging the failure failed:", error);
  });

// Helper to get decrypted API key
export function getApiKey(encryptedKey: string | null): string | null {
  if (!encryptedKey) return null;
  return decrypt(encryptedKey);
}

/**
 * Wrap an integration API call so 401/403 from external APIs become
 * user-facing BAD_REQUEST errors instead of INTERNAL_SERVER_ERROR
 * (which would trigger Sentry alerts for normal user issues).
 */
async function withIntegrationErrorHandling<T>(
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (error instanceof IntegrationAuthError) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: error.message,
      });
    }
    throw error;
  }
}

/**
 * The answer of a connection test. `unavailable`: the provider does not
 * answer now, and the connection is kept.
 */
async function connectionAnswer(
  db: typeof DbClient,
  userId: string,
  provider: AccountingProviderId,
  result: ConnectionResult,
) {
  if (result === "active") {
    await recordConnectionState(db, userId, provider, true);
  }
  const name = PROVIDER_NAMES[provider];
  const message = {
    active: () =>
      tr("serverErrors", `integrations.${provider}.connectionActive`),
    refused: () => tr("serverSync", "integrations.authExpired", { name }),
    unavailable: () =>
      tr("serverErrors", "integrations.connectionUnavailable", { name }),
    failed: () =>
      tr("serverErrors", `integrations.${provider}.connectionFailed`),
  }[result];
  return {
    connected: result === "active",
    unavailable: result === "unavailable",
    message: await message(),
  };
}

/**
 * Get a Dinero client, supporting both OAuth (new) and API key (legacy).
 * OAuth users get automatic token refresh; legacy users use stored API key.
 */
export async function getDineroClient(
  db: typeof DbClient,
  userId: string,
): Promise<DineroIntegration> {
  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: {
      dineroRefreshToken: true,
      dineroApiKey: true,
      dineroOrganizationId: true,
    },
  });

  // OAuth flow: has refresh token
  if (user?.dineroRefreshToken) {
    // @ts-expect-error - db type mismatch between drizzle versions
    const token = await getValidDineroToken(db, userId).catch((error) => {
      // Ikke en udløbet forbindelse: brugeren skal bare prøve igen.
      if (error instanceof DineroUnavailableError) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error.message,
          cause: error,
        });
      }
      throw error;
    });
    if (!token) {
      throw badRequest(await tr("serverErrors", "integrations.dinero.expired"));
    }
    const dinero = new DineroIntegration(
      token.accessToken,
      token.organizationId,
    );
    dinero.setAuthRefresh(async () => {
      // @ts-expect-error - db type mismatch between drizzle versions
      const fresh = await forceRefreshDineroToken(db, userId);
      if (!fresh) return false;
      dinero.updateApiKey(fresh.accessToken);
      return true;
    });
    return dinero;
  }

  // Legacy: old API key
  const apiKey = getApiKey(user?.dineroApiKey || null);
  if (!apiKey || !user?.dineroOrganizationId) {
    throw badRequest(
      await tr("serverErrors", "integrations.dinero.notConnectedShort"),
    );
  }
  return new DineroIntegration(apiKey, user.dineroOrganizationId);
}

// Shared helpers for time-tracker importers

/** The user's choice among the new clients in a file, by ImportClient.key. */
const newClientsInput = z.array(z.string()).optional();

const csvDateFormat = z.enum([
  "YYYY-MM-DD",
  "MM/DD/YYYY",
  "DD/MM/YYYY",
  "DD.MM.YYYY",
  "M/D/YYYY",
]);

/** The provided date format, or the one the first rows of the file show. */
async function resolveDateFormat(
  csvContent: string,
  provided?: DateFormat,
): Promise<DateFormat> {
  if (provided) return provided;
  const samples = csvContent
    .split("\n")
    .slice(1, 20)
    .map((l) =>
      l
        .split(",")
        .find((p) =>
          /^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(p.trim().replace(/"/g, "")),
        ),
    )
    .filter(Boolean) as string[];
  const detected = detectDateFormat(samples);
  if (detected === "ambiguous") {
    throw badRequest(
      await tr("serverErrors", "integrations.import.ambiguousDate"),
    );
  }
  return detected;
}

async function requireRows<T>(entries: T[]): Promise<T[]> {
  if (entries.length === 0) {
    throw badRequest(
      await tr("serverErrors", "integrations.import.noValidRows"),
    );
  }
  return entries;
}

type CsvInput = { csvContent: string; dateFormat?: DateFormat };
const readClockify = async (input: CsvInput) =>
  requireRows(
    parseClockifyCSV(
      input.csvContent,
      await resolveDateFormat(input.csvContent, input.dateFormat),
    ),
  );
const readToggl = async (input: CsvInput) =>
  requireRows(
    parseTogglCSV(
      input.csvContent,
      await resolveDateFormat(input.csvContent, input.dateFormat),
    ),
  );
const readHarvest = async (input: { csvContent: string }) =>
  requireRows(parseHarvestCSV(input.csvContent));

/** The clients in a time export, with the projects and entries of each. */
async function timeRowClients(
  entries: ReadonlyArray<{ client: string; project: string }>,
) {
  const unknownClient = await tr(
    "serverErrors",
    "integrations.import.unknownClient",
  );
  const unknownProject = await tr("serverErrors", "common.unknownProjectName");
  const clientNameOf = (e: { client: string }) => e.client || unknownClient;
  const projectNameOf = (e: { project: string }) => e.project || unknownProject;
  const candidates = nameCandidates(
    groupByClient(entries, clientNameOf, (rows) => ({
      projects: new Set(rows.map(projectNameOf)).size,
      timeEntries: rows.length,
    })),
  );
  return { candidates, clientNameOf, projectNameOf };
}

/** Clients an importer knows only by name. */
const nameCandidates = (list: ImportClient[]): ImportCandidate[] =>
  list.map((client) => ({
    client,
    values: { name: client.name, isActive: true, isArchived: false },
  }));

function logFailedClients(source: string, result: CreatedImportClients) {
  for (const { error } of result.failed) {
    console.error(`${source} import client error:`, error);
  }
}

const importScope = (ctx: {
  planTier: string | null;
  orgId: string | null;
  session: { user: { id: string } };
}): ImportScope => ({
  planTier: ctx.planTier,
  orgId: ctx.orgId,
  userId: ctx.session.user.id,
});

/** Same as importScope where the caller may lack a subscription. */
const contactScope = async (ctx: {
  db: typeof DbClient;
  orgId: string | null;
  session: { user: { id: string } };
}): Promise<ImportScope> => {
  const caller = { orgId: ctx.orgId, userId: ctx.session.user.id };
  return {
    ...caller,
    planTier: await resolveImportPlanTier({ db: ctx.db, ...caller }),
  };
};

/**
 * Create the chosen accounting contacts as clients. A contact that is already
 * a client, by its id in the system or by CVR number, is skipped.
 */
async function createContactClients(
  ctx: Parameters<typeof contactScope>[0],
  source: string,
  contacts: ImportCandidate["values"][],
  match: MatchOptions,
): Promise<{ imported: number; existing: number }> {
  const result = await createImportClients(
    ctx.db,
    await contactScope(ctx),
    contacts.map((values, i) => ({
      client: { key: String(i), name: values.name },
      values,
    })),
    match,
  );
  logFailedClients(source, result);
  return {
    imported: result.created.length,
    existing: contacts.length - result.created.length - result.failed.length,
  };
}

const cvrKey = (cvr: string | null | undefined) =>
  !!cvr && `cvr:${cvr.replace(/\s/g, "")}`;

/** The client that gets tasks from a tool without clients (Trello, Todoist). */
async function collectingClient(
  ctx: Parameters<typeof importScope>[0] & { db: typeof DbClient },
  name: string,
): Promise<string> {
  const result = await createImportClients(
    ctx.db,
    importScope(ctx),
    nameCandidates([{ key: name, name }]),
    byName,
  );
  const id = result.ids.get(name);
  if (!id) throw result.failed[0]?.error;
  return id;
}

async function getOrCreateProject(
  db: typeof import("@/lib/db").db,
  userId: string,
  projectName: string,
  clientId: string,
  cache: Map<string, string>,
  organizationId?: string | null,
  onCreate?: () => void,
): Promise<string> {
  const cacheKey = `${clientId}::${projectName}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  // Check DB by name + userId/orgId + clientId
  const existing = await db.query.projects.findFirst({
    where: (p, { and: andOp, eq: eqOp }) =>
      andOp(
        organizationId
          ? eqOp(p.organizationId, organizationId)
          : eqOp(p.userId, userId),
        eqOp(p.name, projectName),
        eqOp(p.clientId, clientId),
      ),
    columns: { id: true },
  });

  if (existing) {
    cache.set(cacheKey, existing.id);
    return existing.id;
  }

  // Create new project
  const [newProject] = await db
    .insert(projects)
    .values({
      userId,
      organizationId,
      name: projectName,
      clientId,
      status: "active",
    })
    .returning({ id: projects.id });

  cache.set(cacheKey, newProject.id);
  onCreate?.();
  return newProject.id;
}

// cvrapi.dk-fejl er forventede (rate-limit, timeout) og må ikke blive
// INTERNAL_SERVER_ERROR, som sendes til Sentry (TIMETRACK-1Y).
const CVR_TRPC_CODES: Record<CvrLookupErrorKind, TRPCError["code"]> = {
  invalid: "BAD_REQUEST",
  not_found: "NOT_FOUND",
  rate_limited: "TOO_MANY_REQUESTS",
  timeout: "GATEWAY_TIMEOUT",
  unavailable: "BAD_GATEWAY",
};

function toCvrTrpcError(error: unknown): unknown {
  if (!isCvrLookupError(error)) return error;
  return new TRPCError({
    code: CVR_TRPC_CODES[error.kind],
    message: error.message,
  });
}

type InvoiceExportDb = typeof DbClient;

/** An export holds its connection while the provider answers, so only a few may. */
const withExportSlot = createRunSlots(4, { maxWaitMs: 60_000 });

/**
 * Runs one accounting export of an invoice on its own reserved connection,
 * serialized by a session advisory lock: a second export of the same invoice
 * fails at once instead of waiting, so a double click or a retry cannot
 * create or send twice. The connection runs in autocommit, so the provider
 * link, the mail attempt and a renewed Dinero token are committed the moment
 * they are written and survive a crash or a deploy mid-export. If the
 * process dies, Postgres releases the lock with the connection.
 */
async function withInvoiceExportLock<T>(
  invoiceId: string,
  userId: string,
  orgId: string | null,
  /** `lockPid` is the connection that holds the lock (createDraftOnce). */
  fn: (db: InvoiceExportDb, lockPid: number) => Promise<T>,
): Promise<T> {
  return withExportSlot(() =>
    withReservedConnection(async (db) => {
      const key = `invoice-export:${invoiceId.toLowerCase()}`;
      const [lock] = await db.execute<{ acquired: boolean; pid: number }>(
        sql`SELECT pg_try_advisory_lock(hashtextextended(${key}, 0)) AS acquired, pg_backend_pid() AS pid`,
      );
      if (!lock?.acquired) {
        throw conflict(await tr("serverErrors", "invoices.exportInProgress"));
      }
      try {
        const invoice = await db.query.invoices.findFirst({
          columns: { clientId: true },
          where: and(
            eq(invoices.id, invoiceId),
            orgId
              ? eq(invoices.organizationId, orgId)
              : eq(invoices.userId, userId),
            ne(invoices.status, "deleted"),
          ),
        });
        if (!invoice) {
          throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
        }
        await assertClientAccess(db, userId, orgId, invoice.clientId);
        return await fn(db, lock.pid);
      } finally {
        // An unlock that fails on a broken connection is harmless: postgres.js
        // closes the connection, and Postgres drops the lock with it.
        await db
          .execute(sql`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`)
          .catch((error) => {
            console.error("[Invoice export] advisory unlock failed:", error);
          });
      }
    }),
  ).catch(async (error) => {
    if (!(error instanceof RunSlotTimeoutError)) throw error;
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: await tr("serverErrors", "invoices.exportQueueBusy"),
    });
  });
}

/**
 * Filled in by an export the moment the accounting system has booked it, with
 * the link of the draft that was booked, the amounts that were read back and
 * checked before, and the due date it has there.
 */
interface ExportBooking {
  booked?: {
    link: ProviderLink;
    externalId: string | number;
    there: ReadInvoice;
  };
}

/**
 * After the export, when its connection is given back: marks the invoice as
 * sent if it was booked, also when the mail failed afterwards. The invoice may
 * have been edited while it was being booked, so it is compared again under the
 * row lock. An error here must not make a finished export look failed; the sync
 * marks it later.
 */
async function followExport(
  db: typeof DbClient,
  invoiceId: string,
  booking: ExportBooking,
) {
  if (!booking.booked) return;
  const { link, externalId, there } = booking.booked;
  try {
    await saveExportedDueDate(
      db,
      link.provider,
      { invoiceId, externalId },
      there.dueDate,
    );
    await followBookedInvoice(db, link, invoiceId, there);
  } catch (error) {
    console.error(
      `[${link.provider}] marking the invoice as sent failed:`,
      error,
    );
  }
}

/**
 * Refuses a provider mail while any mail of the invoice may already have
 * gone out: an uncertain result (Billy or Dinero) until the user has checked
 * the accounting system, or a confirmed send through this provider.
 */
async function assertProviderEmailCanSend(
  db: InvoiceExportDb,
  provider: InvoiceProvider,
  invoice: ProviderLogInvoice & {
    billyInvoiceId: string | null;
    dineroInvoiceGuid: string | null;
  },
) {
  if (await findUncertainProviderEmail(db, invoice)) {
    throw conflict(await tr("serverErrors", "invoices.providerEmailUncertain"));
  }
  const externalId =
    provider === "billy" ? invoice.billyInvoiceId : invoice.dineroInvoiceGuid;
  if (
    (await getProviderEmailState(db, provider, invoice, externalId)) === "sent"
  ) {
    throw badRequest(
      await tr(
        "serverErrors",
        `integrations.${provider}.invoiceAlreadyExported`,
      ),
    );
  }
}

/** The one unlinked Billy draft that matches the invoice being exported. */
async function findEarlierBillyDraft(
  db: Pick<typeof DbClient, "query">,
  billy: BillyIntegration,
  wanted: {
    contactId: string;
    entryDate: string;
    lines: { quantity: number; unitPrice: number }[];
    creditNote: boolean;
  },
) {
  const drafts = (
    await billy.getInvoices({
      contactId: wanted.contactId,
      state: "draft",
      minEntryDate: wanted.entryDate,
      maxEntryDate: wanted.entryDate,
    })
  ).filter(
    (draft) =>
      draft.id &&
      draft.state === "draft" &&
      draft.contactId === wanted.contactId &&
      draft.entryDate === wanted.entryDate &&
      ((draft.type ?? "invoice") !== "invoice") === wanted.creditNote &&
      sameNetAmount(
        wanted.lines.map((l) => ({ quantity: l.quantity, price: l.unitPrice })),
        wanted.creditNote && draft.amount !== undefined
          ? Math.abs(draft.amount)
          : draft.amount,
      ),
  );
  if (drafts.length === 0) return null;
  const linked = await db.query.invoices.findMany({
    where: inArray(
      invoices.billyInvoiceId,
      drafts.map((draft) => draft.id as string),
    ),
    columns: { billyInvoiceId: true },
  });
  const taken = new Set(linked.map((row) => row.billyInvoiceId));
  const free = drafts.filter((draft) => !taken.has(draft.id ?? null));
  if (free.length > 1) {
    throw conflict(
      await tr("serverErrors", "integrations.earlierDraftDiffers", {
        provider: "Billy",
      }),
    );
  }
  return free[0] ?? null;
}

/**
 * The invoice the user confirmed in SendInvoiceDialog must still be the one
 * TimeTrack would send: same number, total incl. VAT, currency, line count
 * and recipient. Read on the export connection, after the lock.
 */
async function assertProviderSendReview(
  db: InvoiceExportDb,
  expected: ReviewedInvoice,
  scope: { invoiceId: string; userId: string; orgId: string | null },
  recipient: string,
) {
  // Scoped like invoices.sendPreview, which the dialog showed.
  const pdfData = await buildInvoicePdfProps({ ...scope, db });
  if (
    !pdfData ||
    !matchesInvoiceReview(expected, invoiceSendReview(pdfData, recipient))
  ) {
    throw conflict(await tr("serverErrors", "invoices.sendReviewChanged"));
  }
}

/** The answers an export dialog can send along (planExport). */
const exportAnswersInput = {
  /** Services or goods sold abroad without VAT, when the lines do not show it. */
  supplyType: z.enum(SUPPLY_TYPES).optional(),
  /** Export a credit note although its invoice is not in the system. */
  allowUnlinkedCreditNote: z.boolean().optional(),
  /** The earlier attempt that the user has found made no draft. */
  checkedAttemptId: z.string().uuid().optional(),
};

/** The product and VAT zone for a special VAT situation in e-conomic. */
async function pickEconomicVat(
  economic: EconomicIntegration,
  vatCase: VatCase,
  current: {
    choices: unknown;
    productNumber: string | undefined;
    zoneNumber: number;
  },
) {
  const saved = parseEconomicVatId(
    readVatChoices(current.choices, "economic")[vatCase]?.id,
  );
  const productNumber = saved?.productNumber ?? current.productNumber;
  const option = await pickVatOption(
    "economic",
    vatCase,
    current.choices,
    productNumber ? await economicVatOptions(economic, productNumber) : [],
    productNumber ? economicVatId(productNumber, current.zoneNumber) : null,
  );
  return parseEconomicVatId(option?.id);
}

/** The credited invoice in e-conomic, booked or still a draft. */
async function readEconomicOriginal(
  economic: EconomicIntegration,
  original: ExportPlan["original"],
  customerNumber: number | null,
) {
  if (!original) return null;
  const booked = await loadBookedEconomicInvoice(
    economic,
    original,
    customerNumber,
  );
  const invoice =
    booked ??
    (original.economicDraftInvoiceNumber
      ? await economic.getDraftInvoice(original.economicDraftInvoiceNumber)
      : null);
  if (!invoice) return null;
  return {
    // The list of booked invoices leaves out the lines.
    invoice:
      invoice.lines || !invoice.bookedInvoiceNumber
        ? invoice
        : await economic.getBookedInvoice(invoice.bookedInvoiceNumber),
    booked: !!booked,
    amounts: economicAmounts(invoice),
  };
}

/**
 * The country as written on a client abroad. e-conomic only prints it: the VAT
 * comes from the zone.
 */
const countryAbroad = (
  client: Pick<typeof clients.$inferSelect, "country" | "cvrNumber">,
) => (foreignClient(client) && client.country) || undefined;

const bookedEconomicLines = (credited: EconomicInvoice) =>
  (credited.lines ?? []).map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitNetPrice,
    place: line.product?.productNumber,
  }));

const economicCustomerCvr = (customer: EconomicCustomer) =>
  customer.corporateIdentificationNumber || customer.vatNumber || null;

/** The customers that already are clients, by customer number or CVR number. */
async function loadKnownEconomicCustomers(
  db: Pick<typeof DbClient, "query">,
  scope: { userId: string; orgId: string | null },
) {
  const existing = await db.query.clients.findMany({
    where: scope.orgId
      ? eq(clients.organizationId, scope.orgId)
      : eq(clients.userId, scope.userId),
    columns: { economicCustomerNumber: true, cvrNumber: true },
  });
  const plain = (cvr: string | null) => cvr?.replace(/\s/g, "") || null;
  const numbers = new Set(existing.map((c) => c.economicCustomerNumber));
  const cvrs = new Set(existing.map((c) => plain(c.cvrNumber)));
  return {
    has(customer: EconomicCustomer) {
      const cvr = plain(economicCustomerCvr(customer));
      return (
        (!!customer.customerNumber && numbers.has(customer.customerNumber)) ||
        (!!cvr && cvrs.has(cvr))
      );
    },
  };
}

/** Whether the products lead to one and the same VAT code in the zone. */
async function isSameEconomicVat(
  economic: EconomicIntegration,
  productNumbers: string[],
  zoneNumber: number,
) {
  const codes = await Promise.all(
    productNumbers.map(async (number) => {
      const sales = await economic.getProductVat(number).catch((error) => {
        if (isProviderNotFound(error)) return [];
        throw error;
      });
      return sales.find((s) => s.vatZoneNumber === zoneNumber)?.vatCode;
    }),
  );
  return codes[0] !== undefined && new Set(codes).size === 1;
}

/**
 * The product and VAT zone the credited invoice was booked with. Prepaid hours
 * can have their own product, which must still give the same VAT.
 */
async function economicPlaceOf(
  economic: EconomicIntegration,
  plan: ExportPlan,
  credited: EconomicInvoice,
) {
  const zoneNumber = await originalPlace("economic", plan, [
    credited.recipient?.vatZone?.vatZoneNumber,
  ]);
  const products = [
    ...new Set(bookedEconomicLines(credited).flatMap((l) => l.place ?? [])),
  ];
  const isOnePlace =
    products.length > 1 &&
    (await isSameEconomicVat(economic, products, zoneNumber));
  return {
    zoneNumber,
    productNumber: await originalPlace(
      "economic",
      plan,
      isOnePlace ? products.slice(0, 1) : products,
    ),
  };
}

/** Stops when the product for prepaid hours can no longer be invoiced. */
async function assertEconomicPrepaidProduct(
  economic: EconomicIntegration,
  productNumber: string,
) {
  const product = await economic.getProduct(productNumber).catch((error) => {
    if (isProviderNotFound(error)) return null;
    throw error;
  });
  if (!product || product.barred) {
    throw badRequest(
      await tr("serverErrors", "integrations.economic.prepaidProductGone", {
        number: productNumber,
      }),
    );
  }
}

/**
 * An ordinary credit note's lines and VAT zone, as its invoice was booked. The
 * zone is only taken over when every line's product has 25 % VAT there.
 */
async function placeLikeEconomicInvoice(
  economic: EconomicIntegration,
  plan: ExportPlan,
  credited: EconomicInvoice,
  lines: EconomicInvoiceLine[],
  customerZone: number,
) {
  const zoneNumber = credited.recipient?.vatZone?.vatZoneNumber ?? customerZone;
  const booked = bookedEconomicLines(credited);
  const current = lines.map((line) => line.product?.productNumber);
  const withVat = async (products: (string | undefined)[]) => {
    const usable: string[] = [];
    for (const number of new Set(products)) {
      if (!number) continue;
      const sales = await economic.getProductVat(number).catch((error) => {
        if (isProviderNotFound(error)) return [];
        throw error;
      });
      if (
        sales.some(
          (s) => s.vatZoneNumber === zoneNumber && s.rate === 25 && !s.barred,
        )
      ) {
        usable.push(number);
      }
    }
    return usable;
  };
  const { places, note } = await placesLikeOriginal({
    provider: "economic",
    plan,
    lines: lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitNetPrice,
    })),
    booked,
    current,
    usable: () => withVat(booked.map((line) => line.place)),
  });
  if (zoneNumber !== customerZone) {
    const usable = await withVat(places);
    if (!places.every((place) => place && usable.includes(place))) {
      return {
        lines,
        zoneNumber: customerZone,
        note: await placeNote("placedBySettings", "economic", plan),
      };
    }
  }
  return {
    lines: lines.map((line, i) => {
      const productNumber = places[i];
      return {
        ...line,
        product: productNumber ? { productNumber } : undefined,
      };
    }),
    zoneNumber,
    note,
  };
}

/** The draft an earlier attempt made for the same customer, if any. */
async function findEarlierEconomicDraft(
  economic: EconomicIntegration,
  reference: string,
  customerNumber: number,
) {
  const drafts = (
    await economic.findDraftInvoicesByReference(reference)
  ).filter(
    (draft) =>
      draft.references?.other === reference &&
      draft.customer.customerNumber === customerNumber,
  );
  if (drafts.length > 1) {
    throw conflict(
      await tr("serverErrors", "integrations.earlierDraftDiffers", {
        provider: "e-conomic",
      }),
    );
  }
  return drafts[0] ?? null;
}

/**
 * What a contact abroad must be changed to before the invoice is made.
 * TimeTrack used to create every contact as Danish, so that is corrected; any
 * other country, and any VAT number, was chosen by the user and is not
 * overwritten.
 */
async function foreignContactChanges(
  provider: AccountingProviderId,
  plan: ExportPlan,
  contact: { country: string; vatNumber: string | undefined } | null,
  ourNumber: string | null,
) {
  if (!plan.foreign || !contact) return null;
  const { country, vatNumber } = plan.foreign;
  if (contact.country && !["DK", country].includes(contact.country)) {
    throw badRequest(
      await tr("serverErrors", "integrations.vat.customerCountryDiffers", {
        provider: PROVIDER_NAMES[provider],
      }),
    );
  }
  const isEuSale = !!plan.vatCase?.startsWith("eu_");
  const hasNumber = !!normalizeVatNumber(contact.vatNumber ?? "");
  const isSameNumber = isSameVatNumber(contact.vatNumber, ourNumber);
  // The EU sales list is reported per VAT number.
  if (isEuSale && hasNumber && !isSameNumber) {
    throw badRequest(
      await tr("serverErrors", "integrations.vat.customerNumberDiffers", {
        provider: PROVIDER_NAMES[provider],
      }),
    );
  }
  const needsNumber = isEuSale && !!vatNumber && !hasNumber;
  return contact.country !== country || needsNumber
    ? { country, needsNumber, keepsNumber: hasNumber && !isSameNumber }
    : null;
}

type ExportClient = Pick<
  typeof clients.$inferSelect,
  "id" | "country" | "cvrNumber" | "billyId" | "dineroId"
>;

/**
 * The credited invoice's product. Refused when it no longer gives the tax rate
 * the invoice was booked with, e.g. because the contact's country changed.
 */
async function billyPlaceOf(
  plan: ExportPlan,
  credited: BillyInvoice,
  options: VatOption[],
  prepaidProductId: string | null,
) {
  const lines = credited.lines ?? [];
  const taxRateId = await originalPlace(
    "billy",
    plan,
    lines.map((line) => line.taxRateId),
  );
  const used = options.filter(
    (o) =>
      o.vatCode === taxRateId && lines.some((line) => line.productId === o.id),
  );
  const option = used.find((o) => o.id !== prepaidProductId) ?? used[0];
  await originalPlace("billy", plan, [option?.id]);
  return option;
}

/** Billy chooses the VAT from the line's product and the contact's country. */
async function prepareBillyVat(
  billy: BillyIntegration,
  plan: ExportPlan,
  vatCase: VatCase,
  client: ExportClient,
  current: {
    choices: unknown;
    productId: string | null;
    prepaidProductId: string | null;
  },
  credited: BillyInvoice | null,
) {
  const original = followsOriginal(plan) ? credited : null;
  const contactId = client.billyId ?? original?.contactId;
  const contact = contactId
    ? await billy.getContact(contactId)
    : client.cvrNumber
      ? await billy.findContactByCvr(client.cvrNumber)
      : null;
  // A credit note keeps the contact as it was invoiced.
  const changes = original
    ? null
    : await foreignContactChanges(
        "billy",
        plan,
        contact && {
          country: contact.countryId,
          vatNumber: contact.registrationNo,
        },
        client.cvrNumber,
      );
  const options = (await billyVatOptions(billy))({
    countryId:
      (original ? null : plan.foreign?.country) ?? contact?.countryId ?? "DK",
    type: contact?.type ?? (client.cvrNumber ? "company" : "person"),
  });
  const option = original
    ? await billyPlaceOf(plan, original, options, current.prepaidProductId)
    : await pickVatOption(
        "billy",
        vatCase,
        current.choices,
        options,
        current.productId,
      );
  return {
    contact,
    contactChanges: changes && {
      countryId: changes.country,
      ...(changes.needsNumber && {
        registrationNo: normalizeVatNumber(client.cvrNumber ?? ""),
      }),
    },
    productId: option?.id ?? null,
    taxRateId: option?.vatCode ?? null,
    /** The products with the same VAT, e.g. the one for prepaid hours. */
    sameVat: options
      .filter((o) => o.vatCode === option?.vatCode)
      .map((o) => o.id),
  };
}

/** An ordinary credit note's lines, on the products its invoice was booked on. */
async function placeLikeBillyInvoice<L extends BillyInvoice["lines"][number]>(
  billy: BillyIntegration,
  plan: ExportPlan,
  credited: BillyInvoice,
  lines: L[],
  contactId: string,
): Promise<{ lines: L[]; note: string | null }> {
  const { places, note } = await placesLikeOriginal({
    provider: "billy",
    plan,
    lines: lines.map((line) => ({
      ...line,
      description: line.description ?? "",
    })),
    booked: (credited.lines ?? []).map((line) => ({
      ...line,
      description: line.description ?? "",
      place: line.productId,
    })),
    current: lines.map((line) => line.productId),
    usable: async () => {
      const [contact, optionsFor] = await Promise.all([
        billy.getContact(contactId),
        billyVatOptions(billy),
      ]);
      return optionsFor({
        countryId: contact.countryId ?? "DK",
        type: contact.type ?? "company",
      }).flatMap((option) => (option.rate === 25 ? option.id : []));
    },
  });
  return {
    lines: lines.map((line, i) => ({
      ...line,
      productId: places[i] ?? line.productId,
    })),
    note,
  };
}

async function readBillyOriginal(
  billy: BillyIntegration,
  original: ExportPlan["original"],
) {
  if (!original?.billyInvoiceId) return null;
  const invoice = await billy.getInvoiceWithLines(original.billyInvoiceId);
  if (invoice.state === "voided") return null;
  return {
    invoice: { ...invoice, id: original.billyInvoiceId },
    booked: invoice.state !== "draft",
    amounts: billyAmounts(invoice),
  };
}

/** Dinero chooses the VAT from the line's account. */
async function prepareDineroVat(
  dinero: DineroIntegration,
  plan: ExportPlan,
  vatCase: VatCase,
  client: ExportClient,
  current: { choices: unknown; accountNumber: number | null },
  credited: DineroInvoice | null,
) {
  if (credited && followsOriginal(plan)) {
    return {
      contact: await dinero.getContact(client.dineroId ?? credited.contactGuid),
      // A credit note keeps the contact as it was invoiced.
      contactChanges: null,
      accountNumber: await originalPlace(
        "dinero",
        plan,
        credited.productLines.map((line) => line.accountNumber),
      ),
    };
  }
  const contact = client.dineroId
    ? await dinero.getContact(client.dineroId)
    : await findDineroContact(
        dinero,
        plan.foreign ?? foreignClient(client),
        client,
      );
  const changes = await foreignContactChanges(
    "dinero",
    plan,
    contact && { country: contact.countryKey, vatNumber: contact.vatNumber },
    client.cvrNumber,
  );
  const option = await pickVatOption(
    "dinero",
    vatCase,
    current.choices,
    await dineroVatOptions(dinero),
    current.accountNumber ? String(current.accountNumber) : null,
  );
  return {
    contact,
    contactChanges: changes && {
      countryKey: changes.country,
      vatNumber: changes.keepsNumber
        ? undefined
        : (plan.foreign?.vatNumber ?? undefined),
    },
    accountNumber: option ? Number(option.id) : null,
  };
}

/** An ordinary credit note's lines, on the accounts its invoice was booked on. */
async function placeLikeDineroInvoice(
  dinero: DineroIntegration,
  plan: ExportPlan,
  credited: DineroInvoice,
  lines: DineroProductLine[],
): Promise<{ lines: DineroProductLine[]; note: string | null }> {
  const asLine = (line: DineroProductLine) => ({
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.baseAmountValue,
    place: line.accountNumber,
  });
  const { places, note } = await placesLikeOriginal({
    provider: "dinero",
    plan,
    lines: lines.map(asLine),
    booked: credited.productLines
      .filter((line) => line.lineType !== "Text")
      .map(asLine),
    current: lines.map((line) => line.accountNumber),
    usable: async () =>
      (await dineroVatOptions(dinero)).flatMap((option) =>
        option.rate === 25 ? Number(option.id) : [],
      ),
  });
  return {
    lines: lines.map((line, i) =>
      places[i] === line.accountNumber
        ? line
        : // The user's products can belong to the account in the settings.
          { ...line, accountNumber: places[i], productGuid: undefined },
    ),
    note,
  };
}

/** Eight digits can be both a Danish and a foreign number: check the country. */
async function findDineroContact(
  dinero: DineroIntegration,
  foreign: ForeignClient | null,
  client: Pick<ExportClient, "id" | "cvrNumber">,
) {
  const numbers = [foreign?.vatNumber, client.cvrNumber].filter(
    (n): n is string => !!n,
  );
  for (const number of numbers) {
    const found = await dinero.findContactByVat(number);
    if (
      found &&
      (!foreign ||
        found.countryKey === foreign.country ||
        found.externalReference === client.id)
    ) {
      return found;
    }
  }
  return dinero.findContactByReference(client.id);
}

async function readDineroOriginal(
  dinero: DineroIntegration,
  original: ExportPlan["original"],
) {
  if (!original?.dineroInvoiceGuid) return null;
  const invoice = await dinero.getVoucher(
    original.dineroInvoiceGuid,
    "invoice",
  );
  if (isDeletedDineroDraft(invoice)) return "deleted";
  return {
    invoice,
    booked: invoice.status !== "Draft",
    ...readDineroInvoice(invoice),
  };
}

/** Saves the booked number, and the payment when e-conomic shows it. */
async function syncEconomicInvoice(
  db: typeof DbClient,
  economic: EconomicIntegration,
  invoice: Parameters<typeof findBookedEconomicInvoice>[1] & {
    id: string;
    status: string | null;
    economicDraftInvoiceNumber: number | null;
    client: { economicCustomerNumber: number | null } | null;
  },
  unsentDraft?: "leave",
) {
  const booked = await findBookedEconomicInvoice(
    economic,
    invoice,
    invoice.client?.economicCustomerNumber,
  );
  const link =
    booked &&
    (await saveEconomicBookedNumber(db, invoice, booked.bookedInvoiceNumber));
  const updated =
    !!link &&
    (await applyProviderStatus(
      db,
      link,
      invoice,
      { ...booked, isBooked: true },
      unsentDraft,
    ));
  return { booked, updated };
}

/**
 * Follows what the accounting system says: a booked draft becomes sent (when
 * its export is marked for it), and a paid invoice becomes paid. A marked draft
 * with other amounts than the booked ones stays a draft, also when it is paid
 * there: paid locks the amounts too. The check of a single invoice also pays a
 * draft without the mark, as it always has; "Sync now" leaves it. `link` is the
 * one the system was asked with; an invoice with another link is not changed.
 */
async function applyProviderStatus(
  db: typeof DbClient,
  link: ProviderLink,
  invoice: { id: string; status: string | null },
  there: ReadInvoice & { isBooked: boolean; isPaid: boolean },
  unsentDraft?: "leave",
): Promise<boolean> {
  let sent = false;
  if (invoice.status === "draft" && there.isBooked) {
    const result = await followBookedInvoice(db, link, invoice.id, there);
    if (result.blocked) return false;
    sent = result.sent;
  }
  if (invoice.status === "draft" && !sent && unsentDraft === "leave") {
    return false;
  }
  // markInvoicePaid leaves such a draft alone; tell the user why.
  if (
    invoice.status === "draft" &&
    !sent &&
    there.isPaid &&
    (await loadMissingPriceLines(db, invoice.id)).length > 0
  ) {
    await logStaysDraft(db, link.provider, invoice.id, "priceMissing");
    return false;
  }
  const paid =
    there.isPaid && invoice.status !== "paid"
      ? await markInvoicePaid(db, {
          invoiceId: invoice.id,
          link,
          paidDate: new Date(),
          previousStatus: sent ? "sent" : invoice.status,
        })
      : null;
  return sent || !!paid;
}

export const integrationsRouter = router({
  // CVR lookup
  cvrLookup: protectedProcedure
    .input(
      z.object({
        cvrNumber: z.string().min(8).max(10),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Rate limiting - prevent abuse of external CVR API
      const rateLimitKey = userRateLimitKey(
        ctx.session.user.id,
        "integrations.cvrLookup",
      );
      await rateLimiter.checkOrThrow(rateLimitKey, "cvr");

      // Ukendt nummer kaster CvrLookupError("not_found") → NOT_FOUND.
      return lookupCVR(input.cvrNumber).catch((error) => {
        throw toCvrTrpcError(error);
      });
    }),

  // Smart CVR search — accepts name, phone, or CVR number
  cvrSearch: protectedProcedure
    .input(
      z.object({
        query: z.string().min(2).max(100),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const rateLimitKey = userRateLimitKey(
        ctx.session.user.id,
        "integrations.cvrSearch",
      );
      await rateLimiter.checkOrThrow(rateLimitKey, "cvr");

      const company = await searchCVR(input.query).catch((error) => {
        throw toCvrTrpcError(error);
      });

      return company;
    }),

  // CVR name suggestions (list) for type-ahead in the desktop customer form
  cvrSuggest: protectedProcedure
    .input(
      z.object({
        query: z.string().trim().min(2).max(100),
        limit: z.number().int().min(1).max(10).optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const rateLimitKey = userRateLimitKey(
        ctx.session.user.id,
        "integrations.cvrSuggest",
      );
      await rateLimiter.checkOrThrow(rateLimitKey, "cvrSuggest");

      return searchCVRMany(input.query, input.limit ?? 8).catch((error) => {
        throw toCvrTrpcError(error);
      });
    }),

  // Test Billy connection
  testBillyConnection: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user?.billyApiKey) {
      return {
        connected: false,
        unavailable: false,
        message: await tr("serverErrors", "integrations.billy.noApiKey"),
      };
    }

    try {
      const apiKey = getApiKey(user?.billyApiKey || null);
      if (!apiKey) {
        return {
          connected: false,
          unavailable: false,
          message: await tr("serverErrors", "integrations.billy.decryptFailed"),
        };
      }
      const billy = new BillyIntegration(apiKey);
      return await connectionAnswer(
        ctx.db,
        userId,
        "billy",
        await billy.testConnection(),
      );
    } catch (error) {
      return {
        connected: false,
        unavailable: false,
        message:
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "integrations.unknownErrorOccurred"),
      };
    }
  }),

  // Test Dinero connection
  testDineroConnection: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    // Check for either OAuth or legacy connection
    const hasOAuth = !!user?.dineroRefreshToken;
    const hasLegacy = !!user?.dineroApiKey && !!user?.dineroOrganizationId;
    if (!hasOAuth && !hasLegacy) {
      return {
        connected: false,
        unavailable: false,
        message: await tr("serverErrors", "integrations.dinero.notConnected"),
      };
    }

    try {
      const dinero = await getDineroClient(ctx.db, userId);
      return await connectionAnswer(
        ctx.db,
        userId,
        "dinero",
        await dinero.testConnection(),
      );
    } catch (error) {
      // Visma could not renew the token now; the connection is kept.
      if (
        error instanceof DineroUnavailableError ||
        (error instanceof TRPCError &&
          error.cause instanceof DineroUnavailableError)
      ) {
        return connectionAnswer(ctx.db, userId, "dinero", "unavailable");
      }
      return {
        connected: false,
        unavailable: false,
        message:
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "integrations.unknownErrorOccurred"),
      };
    }
  }),

  // Import contacts from Billy
  importBillyContacts: subscribedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user?.billyApiKey) {
      throw badRequest(await tr("serverErrors", "integrations.billy.noApiKey"));
    }

    const apiKey = getApiKey(user?.billyApiKey || null);
    if (!apiKey)
      throw badRequest(await tr("serverErrors", "integrations.billy.noApiKey"));
    const billy = new BillyIntegration(apiKey);
    const contacts = await billy.getContacts();

    // Get existing clients to check for matches by billyId or CVR
    const existingClients = await ctx.db.query.clients.findMany({
      where: ctx.orgId
        ? eq(clients.organizationId, ctx.orgId)
        : eq(clients.userId, userId),
      columns: { billyId: true, cvrNumber: true },
    });

    // Create sets for fast lookup
    const importedBillyIds = new Set(
      existingClients.map((c) => c.billyId).filter(Boolean),
    );
    const existingCvrNumbers = new Set(
      existingClients
        .map((c) => c.cvrNumber?.replace(/\s/g, ""))
        .filter(Boolean),
    );

    // Check if contact is already imported (by billyId or CVR)
    const isAlreadyImported = (contact: (typeof contacts)[0]) => {
      if (importedBillyIds.has(contact.id)) return true;
      if (contact.registrationNo) {
        const normalizedCvr = contact.registrationNo.replace(/\s/g, "");
        if (existingCvrNumbers.has(normalizedCvr)) return true;
      }
      return false;
    };

    const importedCount = contacts.filter(isAlreadyImported).length;

    // Return all contacts with alreadyImported flag
    return {
      count: contacts.length,
      importedCount,
      capacity: await clientCapacity(ctx.db, importScope(ctx)),
      contacts: contacts.map((contact) => ({
        ...contact,
        alreadyImported: isAlreadyImported(contact),
      })),
    };
  }),

  // Import contacts from Dinero — returns every contact with an
  // alreadyImported flag, same shape as importBillyContacts so the UI can
  // render both with one component.
  importDineroContacts: subscribedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const dinero = await getDineroClient(ctx.db, userId);
    const allContacts = await dinero.getAllContacts();

    const existingClients = await ctx.db.query.clients.findMany({
      where: ctx.orgId
        ? eq(clients.organizationId, ctx.orgId)
        : eq(clients.userId, userId),
      columns: { dineroId: true, cvrNumber: true },
    });
    const existingDineroIds = new Set(
      existingClients.map((c) => c.dineroId).filter(Boolean),
    );
    const existingCvrNumbers = new Set(
      existingClients
        .map((c) => c.cvrNumber?.replace(/\s/g, ""))
        .filter(Boolean),
    );

    const isAlreadyImported = (c: (typeof allContacts)[number]) => {
      if (c.contactGuid && existingDineroIds.has(c.contactGuid)) return true;
      if (c.vatNumber) {
        const normalized = c.vatNumber.replace(/\s/g, "");
        if (existingCvrNumbers.has(normalized)) return true;
      }
      return false;
    };

    const importedCount = allContacts.filter(isAlreadyImported).length;

    return {
      count: allContacts.length,
      importedCount,
      capacity: await clientCapacity(ctx.db, importScope(ctx)),
      contacts: allContacts.map((c) => ({
        ...c,
        alreadyImported: isAlreadyImported(c),
      })),
    };
  }),

  // Sync Billy contacts to TimeTrack
  syncBillyToTimeTrack: moduleWriteNoSubProcedure("clients")
    .input(
      z.object({
        contactIds: z.array(z.string()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      if (!user?.billyApiKey) {
        throw badRequest(
          await tr("serverErrors", "integrations.billy.noApiKey"),
        );
      }

      const apiKey = getApiKey(user?.billyApiKey || null);
      if (!apiKey)
        throw badRequest(
          await tr("serverErrors", "integrations.billy.noApiKey"),
        );
      const billy = new BillyIntegration(apiKey);
      const allContacts = await billy.getContacts();

      // Get selected contacts
      const selectedContacts = allContacts.filter((c) =>
        input.contactIds.includes(c.id),
      );

      const { imported, existing } = await createContactClients(
        ctx,
        "Billy",
        selectedContacts.map((contact) => {
          // Get email from primary contact person if available
          const primaryContactPerson =
            contact.contactPersons?.find((p) => p.isPrimary) ||
            contact.contactPersons?.[0];
          return {
            name: contact.name,
            email: primaryContactPerson?.email || null,
            phone: contact.phone || null,
            company: contact.type === "company" ? contact.name : null,
            address: contact.street || null,
            city: contact.cityText || null,
            postalCode: contact.zipcodeText || null,
            country: contact.countryId === "DK" ? "Danmark" : null,
            cvrNumber: contact.registrationNo || null,
            billyId: contact.id, // Save Billy ID for tracking
            isActive: true,
            isArchived: false,
          };
        }),
        {
          identify: (c) => [
            !!c.billyId && `id:${c.billyId}`,
            cvrKey(c.cvrNumber),
          ],
          withinFile: false,
        },
      );

      return {
        imported,
        skipped: existing,
        total: input.contactIds.length,
      };
    }),

  // Sync Dinero contacts to TimeTrack
  syncDineroToTimeTrack: moduleWriteNoSubProcedure("clients")
    .input(
      z.object({
        contactIds: z.array(z.string()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const dinero = await getDineroClient(ctx.db, userId);
      const allContacts = await dinero.getAllContacts();

      // Filter to only selected contacts
      const selectedContacts = allContacts.filter((c) =>
        input.contactIds.includes(c.contactGuid || ""),
      );

      const { imported } = await createContactClients(
        ctx,
        "Dinero",
        selectedContacts.map((contact) => ({
          name: contact.name,
          email: contact.email || null,
          phone: contact.phone || null,
          company: !contact.isPerson ? contact.name : null,
          address: contact.street || null,
          city: contact.city || null,
          postalCode: contact.zipCode || null,
          country: contact.countryKey === "DK" ? "Danmark" : null,
          cvrNumber: contact.vatNumber || null,
          dineroId: contact.contactGuid || null,
          isActive: true,
          isArchived: false,
        })),
        {
          identify: (c) => [
            !!c.dineroId && `id:${c.dineroId}`,
            cvrKey(c.cvrNumber),
          ],
        },
      );

      return {
        imported,
        total: selectedContacts.length,
        /** Chosen contacts that Dinero no longer returns. */
        notFound: input.contactIds.length - selectedContacts.length,
      };
    }),

  // Get Billy accounts (for account mapping)
  getBillyAccounts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    const apiKey = getApiKey(user?.billyApiKey || null);
    if (!apiKey) {
      throw badRequest(await tr("serverErrors", "integrations.billy.noApiKey"));
    }

    const billy = new BillyIntegration(apiKey);
    return withIntegrationErrorHandling(async () => {
      const accounts = await billy.getRevenueAccounts();

      return accounts.map((a) => ({
        id: a.id,
        accountNo: a.accountNo,
        name: a.name,
      }));
    });
  }),

  // Get Billy products for invoice lines
  getBillyProducts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    const apiKey = getApiKey(user?.billyApiKey || null);
    if (!apiKey) {
      throw badRequest(await tr("serverErrors", "integrations.billy.noApiKey"));
    }

    const billy = new BillyIntegration(apiKey);
    return withIntegrationErrorHandling(async () => {
      const products = await billy.getProducts();

      return {
        products: products
          .filter((p) => !p.isArchived)
          .map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            productNo: p.productNo,
          })),
        defaultProductId: user?.billyDefaultProductId || null,
      };
    });
  }),

  // Set default Billy product for invoice lines
  setBillyDefaultProduct: orgAdminProcedure
    .input(z.object({ productId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      await ctx.db
        .update(users)
        .set({
          billyDefaultProductId: input.productId,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      return { success: true };
    }),

  // Get Billy product mapping (default + klippekort)
  getBillyProductMapping: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        billyDefaultProductId: true,
        billyKlippekortProductId: true,
      },
    });

    return {
      defaultProductId: user?.billyDefaultProductId ?? null,
      klippekortProductId: user?.billyKlippekortProductId ?? null,
    };
  }),

  // Set Billy klippekort product
  setBillyKlippekortProduct: orgAdminProcedure
    .input(z.object({ productId: z.string().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      await ctx.db
        .update(users)
        .set({
          billyKlippekortProductId: input.productId,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      return { success: true };
    }),

  // Get Billy invoice line settings (type and template)
  getBillyLineSettings: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    return {
      lineType:
        (user?.billyLineType as "per_entry" | "combined") || "per_entry",
      lineTemplate:
        user?.billyLineTemplate ||
        "{{beskrivelse}} | Dato: {{dato}} | Tidsforbrug: {{tidsforbrug}}",
    };
  }),

  // Set Billy invoice line settings
  setBillyLineSettings: orgAdminProcedure
    .input(
      z.object({
        lineType: z.enum(["per_entry", "combined"]),
        lineTemplate: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      await ctx.db
        .update(users)
        .set({
          billyLineType: input.lineType,
          billyLineTemplate: input.lineTemplate,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      return { success: true };
    }),

  // Get Dinero invoice line settings (type and template)
  getDineroLineSettings: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    return {
      lineType:
        (user?.dineroLineType as "per_entry" | "combined") || "per_entry",
      lineTemplate:
        user?.dineroLineTemplate ||
        "{{beskrivelse}} | Dato: {{dato}} | Tidsforbrug: {{tidsforbrug}}",
      defaultAccountNumber: user?.dineroDefaultAccountNumber ?? null,
    };
  }),

  // Set Dinero invoice line settings
  setDineroLineSettings: orgAdminProcedure
    .input(
      z.object({
        lineType: z.enum(["per_entry", "combined"]),
        lineTemplate: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      await ctx.db
        .update(users)
        .set({
          dineroLineType: input.lineType,
          dineroLineTemplate: input.lineTemplate,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      return { success: true };
    }),

  // Set default Dinero account number (null clears it)
  setDineroDefaultAccount: orgAdminProcedure
    .input(z.object({ accountNumber: z.number().int().positive().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      await ctx.db
        .update(users)
        .set({
          dineroDefaultAccountNumber: input.accountNumber,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      return { success: true };
    }),

  // Export client to Billy
  exportClientToBilly: moduleWriteNoSubProcedure("clients")
    .input(
      z.object({
        clientId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const apiKey = getApiKey(user?.billyApiKey || null);
      if (!apiKey) {
        throw badRequest(
          await tr("serverErrors", "integrations.billy.noApiKey"),
        );
      }

      // Get the client — verify ownership to prevent IDOR
      const client = await ctx.db.query.clients.findFirst({
        where: and(
          eq(clients.id, input.clientId),
          ctx.orgId
            ? eq(clients.organizationId, ctx.orgId)
            : eq(clients.userId, userId),
        ),
      });

      if (!client) {
        throw notFound(await tr("serverErrors", "common.clientNotFound"));
      }

      const billy = new BillyIntegration(apiKey);

      // Billy takes the VAT from the contact's country, so a client abroad who
      // is billed Danish VAT must stay Danish there.
      const countryId =
        parseVatTreatment(client.vatTreatment) === "standard"
          ? undefined
          : foreignClient(client)?.country;

      try {
        // Check if client already exists in Billy (by CVR if available)
        let billyContact = client.cvrNumber
          ? await billy.findContactByCvr(client.cvrNumber)
          : null;

        if (billyContact) {
          // Update existing contact
          billyContact = await billy.updateContact(
            billyContact.id,
            convertToBillyContact({
              name: client.name,
              email: client.email || undefined,
              phone: client.phone || undefined,
              address: client.address || undefined,
              city: client.city || undefined,
              postalCode: client.postalCode || undefined,
              cvrNumber: client.cvrNumber || undefined,
              countryId,
            }),
          );
        } else {
          // Create new contact
          billyContact = await billy.createContact(
            convertToBillyContact({
              name: client.name,
              email: client.email || undefined,
              phone: client.phone || undefined,
              address: client.address || undefined,
              city: client.city || undefined,
              postalCode: client.postalCode || undefined,
              cvrNumber: client.cvrNumber || undefined,
              countryId,
            }),
          );
        }

        // Update client with Billy ID
        await ctx.db
          .update(clients)
          .set({
            billyId: billyContact.id,
            updatedAt: new Date(),
          })
          .where(eq(clients.id, input.clientId));

        await logSync(
          ctx.db,
          userId,
          "billy",
          "export_client",
          "success",
          1,
          0,
          undefined,
          { clientId: input.clientId, billyId: billyContact.id },
        );

        return {
          success: true,
          billyId: billyContact.id,
          message: await tr(
            "serverErrors",
            "integrations.billy.clientExported",
          ),
        };
      } catch (error) {
        await logSync(
          ctx.db,
          userId,
          "billy",
          "export_client",
          "error",
          0,
          1,
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "common.unknownError"),
          { clientId: input.clientId },
        );
        throw error;
      }
    }),

  // Export invoice to Billy
  exportInvoiceToBilly: moduleWriteNoSubProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        // New per-invoice settings
        action: z.enum(["draft", "approve", "send"]).default("draft"),
        productId: z.string().optional(), // If not provided, uses user default
        // Left out: the due date on the invoice decides.
        paymentTermsDays: z.number().int().min(0).max(365).optional(),
        contactMessage: z.string().optional(),
        // Invoice line template settings
        lineType: z.enum(["per_entry", "combined"]).default("per_entry"),
        lineTemplate: z
          .string()
          .default(
            "{{beskrivelse}} | Dato: {{dato}} | Tidsforbrug: {{tidsforbrug}}",
          ),
        // Legacy fields (kept for backwards compatibility)
        autoApprove: z.boolean().default(false),
        sendEmail: z.boolean().default(false),
        expectedRecipient: z.string().optional(),
        // What SendInvoiceDialog showed (TimeTrack's own PDF totals). The
        // server rebuilds it under the export lock and refuses the send when
        // it changed. Billy may still compute its own VAT on the lines.
        expectedInvoice: reviewedInvoiceSchema.optional(),
        ...exportAnswersInput,
      }),
    )
    .use(async ({ ctx, input, next }) => {
      const booking: ExportBooking = {};
      const result = await withInvoiceExportLock(
        input.invoiceId,
        ctx.session.user.id,
        ctx.orgId,
        (db, lockPid) =>
          next({ ctx: { invoiceExportDb: db, lockPid, booking } }),
      );
      await followExport(ctx.db, input.invoiceId, booking);
      return result;
    })
    .mutation(async ({ ctx, input }) => {
      const db = ctx.invoiceExportDb;
      const userId = ctx.session.user.id;

      const user = await db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const apiKey = getApiKey(user?.billyApiKey || null);
      if (!apiKey) {
        throw badRequest(
          await tr("serverErrors", "integrations.billy.noApiKey"),
        );
      }

      // Get the invoice with client and time entries — verify ownership to prevent IDOR
      const invoice = await db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.invoiceId),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
        with: {
          client: true,
          lines: true,
          timeEntries: {
            with: {
              project: true,
              prepaidPackage: true,
            },
          },
        },
      });

      if (!invoice) {
        throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
      }

      const { billyInvoiceId } = invoice;
      if (billyInvoiceId) {
        throw await alreadyExported("billy", invoice, async () => {
          const billy = new BillyIntegration(apiKey);
          return (await billy.getInvoice(billyInvoiceId)).state === "draft";
        });
      }

      // Normalize Drizzle relation types
      const invoiceClient = Array.isArray(invoice.client)
        ? invoice.client[0]
        : invoice.client;
      if (!invoiceClient) {
        throw badRequest(
          await tr("serverErrors", "integrations.invoiceMissingClient"),
        );
      }
      await assertPricesSet(db, invoice.id, invoice);
      const scope = { userId, orgId: ctx.orgId };
      const plan = await planExport(
        db,
        "billy",
        invoice,
        invoiceClient,
        scope,
        input,
      );
      const { totals } = plan;
      const recipient = invoiceClient.email?.trim() ?? "";
      if (
        input.expectedRecipient !== undefined &&
        input.expectedRecipient.trim() !== recipient
      ) {
        throw badRequest(await tr("serverErrors", "invoices.recipientChanged"));
      }
      const sendsEmail = input.action === "send" || input.sendEmail;
      if (sendsEmail) {
        await assertProviderEmailCanSend(db, "billy", invoice);
        if (input.expectedInvoice) {
          await assertProviderSendReview(
            db,
            input.expectedInvoice,
            { invoiceId: invoice.id, ...scope },
            recipient,
          );
        }
      }

      const billy = new BillyIntegration(apiKey);

      try {
        // Ensure client exists in Billy
        let billyContactId = invoiceClient.billyId;
        console.warn(
          "[Billy Export] Starting export for invoice:",
          input.invoiceId,
        );
        console.warn("[Billy Export] Client billyId:", billyContactId);

        // Settled before anything is created in Billy
        const creditedExport = plan.isCreditNote
          ? await findCreditedExport({
              db,
              provider: "billy",
              plan,
              scope,
              answers: input,
              read: () => readBillyOriginal(billy, plan.original),
            })
          : null;
        const credited = creditedExport?.invoice ?? null;
        const vat = plan.vatCase
          ? await prepareBillyVat(
              billy,
              plan,
              plan.vatCase,
              invoiceClient,
              {
                choices: user?.accountingVatChoices,
                productId:
                  input.productId || user?.billyDefaultProductId || null,
                prepaidProductId: user?.billyKlippekortProductId ?? null,
              },
              credited,
            )
          : null;

        if (!billyContactId) {
          // Try to find existing contact by CVR first
          const clientData = convertToBillyContact({
            name: invoiceClient.name,
            email: invoiceClient.email || undefined,
            phone: invoiceClient.phone || undefined,
            address: invoiceClient.address || undefined,
            city: invoiceClient.city || undefined,
            postalCode: invoiceClient.postalCode || undefined,
            cvrNumber: invoiceClient.cvrNumber || undefined,
            countryId: plan.foreign?.country,
          });

          let billyContact = vat
            ? vat.contact
            : invoiceClient.cvrNumber
              ? await billy.findContactByCvr(invoiceClient.cvrNumber)
              : null;

          if (billyContact) {
            // Found existing contact by CVR — reuse its ID
            console.warn(
              "[Billy Export] Found existing contact by CVR:",
              billyContact.id,
            );
            billyContactId = billyContact.id;
          } else {
            // Create new contact
            console.warn("[Billy Export] Creating contact in Billy...");
            billyContact = await billy.createContact(clientData);
            billyContactId = billyContact.id;
          }
          console.warn("[Billy Export] Got billyContactId:", billyContactId);

          if (!billyContactId) {
            throw new Error(
              await tr("serverErrors", "integrations.billy.clientCreateFailed"),
            );
          }

          // Update client with Billy ID
          console.warn("[Billy Export] Updating client in DB...");
          await db
            .update(clients)
            .set({
              billyId: billyContactId,
              updatedAt: new Date(),
            })
            .where(eq(clients.id, invoice.clientId));
          console.warn("[Billy Export] Client updated in DB");
        }

        if (vat?.contactChanges) {
          await billy.updateContact(billyContactId, vat.contactChanges);
        }

        // Billy mails to a contact person. Without one with the confirmed
        // address, stop before anything is created or approved.
        const contactPerson = sendsEmail
          ? await billy.findContactPersonByEmail(billyContactId, recipient)
          : null;
        if (sendsEmail && !contactPerson?.id) {
          throw badRequest(
            await tr("serverErrors", "integrations.billy.noContactPerson"),
          );
        }

        // Get product IDs for invoice lines (Billy requires productId per line)
        let defaultProductId =
          vat?.productId || input.productId || user?.billyDefaultProductId;
        if (!defaultProductId) {
          console.warn(
            "[Billy Export] No product specified, getting or creating default...",
          );
          const defaultProduct = await billy.getOrCreateDefaultProduct();
          if (!defaultProduct?.id) {
            throw new Error(
              await tr("serverErrors", "integrations.billy.productWithoutId", {
                json: responseFields(defaultProduct),
              }),
            );
          }
          defaultProductId = defaultProduct.id;
          await db
            .update(users)
            .set({ billyDefaultProductId: defaultProductId })
            .where(eq(users.id, userId));
        }
        const klippekortProductId =
          user?.billyKlippekortProductId &&
          (!vat?.productId ||
            vat.sameVat.includes(user.billyKlippekortProductId))
            ? user.billyKlippekortProductId
            : defaultProductId;
        console.warn(
          "[Billy Export] Using defaultProductId:",
          defaultProductId,
          "klippekortProductId:",
          klippekortProductId,
        );

        // Billy adds VAT from its own settings, not per line
        const providerLines = providerInvoiceLines(
          { ...invoice, ...(await withCreditedTime(db, invoice, plan)) },
          {
            lineType: input.lineType,
            describeEntry: (entry, hours) =>
              fillLineTemplate(
                input.lineTemplate,
                entry,
                hours,
                invoiceClient.name,
              ),
          },
        );
        const currentLines = (
          plan.isCreditNote ? negated(providerLines) : providerLines
        ).map((line, index) => ({
          // Without it Billy shows the lines in no particular order.
          priority: index + 1,
          productId: line.prepaid ? klippekortProductId : defaultProductId,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
        }));
        const { lines, note: placement } =
          credited && !plan.vatCase
            ? await placeLikeBillyInvoice(
                billy,
                plan,
                credited,
                currentLines,
                billyContactId,
              )
            : { lines: currentLines, note: null };

        console.warn(`[Billy Export] ${lines.length} invoice line(s) prepared`);

        // Billy accepts dueDate directly on invoices (it is a writable field).
        const entryDate = invoice.issueDate;
        const termsDays = exportTermsDays(invoice, input.paymentTermsDays);
        const dueDate = new Date(entryDate);
        dueDate.setDate(dueDate.getDate() + termsDays);

        // Create invoice in Billy
        console.warn(
          "[Billy Export] Creating invoice in Billy with contactId:",
          billyContactId,
        );
        console.warn(
          "[Billy Export] Action:",
          input.action,
          "PaymentDays:",
          termsDays,
        );
        const contactId = billyContactId;
        const { draft, createdNow } = await createDraftOnce<BillyInvoice>({
          db,
          provider: "billy",
          invoice,
          lockPid: ctx.lockPid,
          checkedAttemptId: input.checkedAttemptId,
          // Billy stores no reference of ours, so look for a draft for the same
          // contact and date that no other invoice is linked to.
          find: () =>
            findEarlierBillyDraft(db, billy, {
              contactId,
              entryDate: toLocalDateStr(entryDate),
              lines,
              creditNote: plan.isCreditNote,
            }),
          ensureLogin: () => billy.ensureLogin(),
          create: () =>
            billy.createInvoice({
              contactId,
              type: plan.isCreditNote ? "creditNote" : "invoice",
              state: "draft",
              currencyId: totals.currency,
              entryDate: toLocalDateStr(entryDate),
              dueDate: plan.isCreditNote ? undefined : toLocalDateStr(dueDate),
              lines,
              contactMessage: input.contactMessage || undefined,
              // Left out on an ordinary invoice, which is sent as before.
              ...((plan.isCreditNote || plan.vatCase) && { taxMode: "excl" }),
              ...(plan.isCreditNote && {
                creditedInvoiceId: credited?.id,
                // The invoice's own rate, so the two cancel out in kroner too.
                exchangeRate:
                  totals.currency === "DKK"
                    ? undefined
                    : credited?.exchangeRate,
              }),
            }),
          // Save external ID immediately — before approve/send, so we keep the
          // reference even if those fail or the process dies (the export
          // connection runs in autocommit).
          link: async (created) => {
            if (!created.id) {
              throw new Error(
                await tr(
                  "serverErrors",
                  "integrations.billy.invoiceWithoutId",
                  { json: responseFields(created) },
                ),
              );
            }
            await db
              .update(invoices)
              .set({
                billyInvoiceId: created.id,
                vatSupplyType: plan.supplyType ?? invoice.vatSupplyType,
                updatedAt: new Date(),
              })
              .where(eq(invoices.id, input.invoiceId));
          },
        });
        let billyInvoice = draft;
        const draftId = draft.id as string;
        console.warn(`[Billy Export] Invoice created: id=${draftId}`);

        // The account the draft lives in: the invoice sync only releases the
        // link on a 404 from this same account.
        await logSync(
          db,
          userId,
          "billy",
          LINK_OPERATION,
          "success",
          0,
          0,
          undefined,
          {
            invoiceId: invoice.id,
            externalId: draftId,
            accountId: await billy
              .getOrganization()
              .then((organization) => organization.id)
              .catch(() => undefined),
            ...followMark(toLocalDateStr(dueDate)),
          },
          invoice.organizationId,
        );

        const { note, read: checked } = await checkDraft({
          db,
          provider: "billy",
          invoice,
          userId,
          externalId: draftId,
          plan,
          reversed: creditedExport?.reversed,
          createdNow,
          read: async () => {
            const read = await billy.getInvoiceWithLines(draftId);
            return {
              amounts: billyAmounts(read),
              dueDate: readDueDate(read.dueDate),
              isCreditNote:
                (read.type ?? "invoice") !== "invoice" &&
                (!credited || read.creditedInvoiceId === credited.id),
              placedRight:
                !vat?.taxRateId ||
                read.lines.every((line) => line.taxRateId === vat.taxRateId),
            };
          },
          remove: () => billy.deleteInvoice(draftId),
        });

        // Handle action: approve or send
        const shouldApprove =
          input.action === "approve" ||
          input.action === "send" ||
          input.autoApprove;
        const shouldSend = input.action === "send" || input.sendEmail;

        if (shouldApprove && billyInvoice.id) {
          console.warn("[Billy Export] Approving invoice...");
          billyInvoice = await bookDraft(
            "billy",
            invoice,
            () => billy.approveInvoice(draftId),
            sendsEmail,
          );
          ctx.booking.booked = checked && {
            link: { provider: "billy", externalId: draftId },
            externalId: draftId,
            there: {
              ...checked,
              dueDate: readDueDate(billyInvoice.dueDate) ?? checked.dueDate,
            },
          };
          console.warn("[Billy Export] Invoice approved");
        }

        const externalId = billyInvoice.id;
        const contactPersonId = contactPerson?.id;
        const emailSent = shouldSend && Boolean(externalId && contactPersonId);
        if (emailSent && externalId && contactPersonId) {
          const number = String(
            billyInvoice.invoiceNo ?? invoice.invoiceNumber,
          );
          const email = {
            contactPersonId,
            subject: await tr(
              "serverErrors",
              plan.isCreditNote
                ? "integrations.creditNote.emailSubject"
                : "integrations.billy.emailSubject",
              { number },
            ),
            body:
              input.contactMessage?.trim() ||
              (await tr(
                "serverErrors",
                plan.isCreditNote
                  ? "integrations.creditNote.emailBody"
                  : "integrations.billy.emailBody",
                { number },
              )),
          };
          await sendProviderInvoiceEmail(db, invoice, "billy", externalId, () =>
            billy.sendInvoice(externalId, email),
          );
          console.warn("[Billy Export] Invoice sent");
        }

        await logSync(
          db,
          userId,
          "billy",
          "export_invoice",
          "success",
          1,
          0,
          undefined,
          {
            invoiceId: input.invoiceId,
            billyInvoiceId: billyInvoice.id,
            externalId: billyInvoice.id,
            emailSent,
          },
          invoice.organizationId,
        );

        return {
          success: true,
          billyInvoiceId: billyInvoice.id,
          invoiceNumber: billyInvoice.invoiceNo,
          state: billyInvoice.state,
          message: await tr(
            "serverErrors",
            plan.isCreditNote
              ? "integrations.billy.creditNoteExported"
              : "integrations.billy.invoiceExported",
          ),
          /** Where a credit note was booked, and any rounding difference let through. */
          note: joinNotes(placement, note),
        };
      } catch (error) {
        console.error("[Billy Export] ERROR:", error);
        console.error("[Billy Export] Error type:", typeof error);
        // Extract message from Error instances or IntegrationError objects
        const errorMessage =
          error instanceof Error
            ? error.message
            : error &&
                typeof error === "object" &&
                "message" in error &&
                typeof (error as { message: unknown }).message === "string"
              ? (error as { message: string }).message
              : String(error);
        console.error("[Billy Export] Error message:", errorMessage);
        if (error && typeof error === "object") {
          console.error(
            "[Billy Export] Error details:",
            JSON.stringify(error, null, 2),
          );
        }
        await logFailedExport(
          db,
          userId,
          "billy",
          "export_invoice",
          "error",
          0,
          1,
          errorMessage,
          { invoiceId: input.invoiceId, uncertain: mayHaveSucceeded(error) },
          invoice.organizationId,
        );
        if (error instanceof DraftUncertainError) {
          throw conflict(error.message);
        }
        if (error instanceof ProviderEmailUncertainError) {
          throw conflict(
            await tr("serverErrors", "invoices.providerEmailUncertain"),
          );
        }
        if (error instanceof TRPCError) throw error;
        // Wrap in a proper Error so tRPC serializes the message correctly
        throw new Error(
          await tr("serverErrors", "integrations.billy.exportFailed", {
            message: errorMessage,
          }),
        );
      }
    }),

  // Sync Billy invoice status
  syncBillyInvoiceStatus: moduleWriteNoSubProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const apiKey = getApiKey(user?.billyApiKey || null);
      if (!apiKey) {
        throw badRequest(
          await tr("serverErrors", "integrations.billy.noApiKey"),
        );
      }

      // Get the invoice — verify ownership to prevent IDOR
      const invoice = await ctx.db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.invoiceId),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
      });

      if (!invoice) {
        throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);

      if (!invoice.billyInvoiceId) {
        throw badRequest(
          await tr("serverErrors", "integrations.billy.invoiceNotExported"),
        );
      }

      const billy = new BillyIntegration(apiKey);
      const status = await billy.getInvoiceStatus(
        invoice.billyInvoiceId,
        invoice,
      );

      await applyProviderStatus(
        ctx.db,
        { provider: "billy", externalId: invoice.billyInvoiceId },
        invoice,
        status,
      );

      return {
        billyState: status.state,
        isPaid: status.isPaid,
        balance: status.balance,
      };
    }),

  // Get Dinero accounts (for account mapping)
  getDineroAccounts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const dinero = await getDineroClient(ctx.db, userId);
    return withIntegrationErrorHandling(async () => {
      try {
        const accounts = await dinero.getIncomeAccounts();

        return accounts.map((a) => ({
          accountNumber: a.accountNumber,
          name: a.name,
          vatCode: a.vatCode,
          isDefaultSalesAccount: a.isDefaultSalesAccount ?? false,
        }));
      } catch (error) {
        if (isProviderNotFound(error)) return [];
        throw error;
      }
    });
  }),

  // Export client to Dinero
  exportClientToDinero: moduleWriteNoSubProcedure("clients")
    .input(
      z.object({
        clientId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const dinero = await getDineroClient(ctx.db, userId);

      // Get the client — verify ownership to prevent IDOR
      const client = await ctx.db.query.clients.findFirst({
        where: and(
          eq(clients.id, input.clientId),
          ctx.orgId
            ? eq(clients.organizationId, ctx.orgId)
            : eq(clients.userId, userId),
        ),
      });

      if (!client) {
        throw notFound(await tr("serverErrors", "common.clientNotFound"));
      }

      try {
        const foreign = foreignClient(client);
        // Check if client already exists in Dinero (by CVR if available)
        let dineroContact = foreign
          ? await findDineroContact(dinero, foreign, client)
          : client.cvrNumber
            ? await dinero.findContactByVat(client.cvrNumber)
            : await dinero.findContactByReference(client.id);

        if (dineroContact?.contactGuid) {
          // Update existing contact
          dineroContact = await dinero.updateContact(
            dineroContact.contactGuid,
            convertToDineroContact({
              id: client.id,
              name: client.name,
              email: client.email || undefined,
              phone: client.phone || undefined,
              address: client.address || undefined,
              city: client.city || undefined,
              postalCode: client.postalCode || undefined,
              cvrNumber: client.cvrNumber || undefined,
              foreign,
            }),
          );
        } else {
          // Create new contact
          dineroContact = await dinero.createContact(
            convertToDineroContact({
              id: client.id,
              name: client.name,
              email: client.email || undefined,
              phone: client.phone || undefined,
              address: client.address || undefined,
              city: client.city || undefined,
              postalCode: client.postalCode || undefined,
              cvrNumber: client.cvrNumber || undefined,
              foreign,
            }),
          );
        }

        // Update client with Dinero ID
        await ctx.db
          .update(clients)
          .set({
            dineroId: dineroContact.contactGuid || null,
            updatedAt: new Date(),
          })
          .where(eq(clients.id, input.clientId));

        await logSync(
          ctx.db,
          userId,
          "dinero",
          "export_client",
          "success",
          1,
          0,
          undefined,
          { clientId: input.clientId, dineroId: dineroContact.contactGuid },
        );

        return {
          success: true,
          dineroId: dineroContact.contactGuid,
          message: await tr(
            "serverErrors",
            "integrations.dinero.clientExported",
          ),
        };
      } catch (error) {
        await logSync(
          ctx.db,
          userId,
          "dinero",
          "export_client",
          "error",
          0,
          1,
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "common.unknownError"),
          { clientId: input.clientId },
        );
        throw error;
      }
    }),

  // Export invoice to Dinero
  exportInvoiceToDinero: moduleWriteNoSubProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        // Advanced settings (matching Billy)
        action: z.enum(["draft", "book", "send"]).default("draft"),
        accountNumber: z.number().optional(), // Per-invoice override, fallback to user default
        // Left out: the due date on the invoice decides.
        paymentTermsDays: z.number().int().min(0).max(365).optional(),
        contactMessage: z.string().optional(),
        // Invoice line template settings
        lineType: z.enum(["per_entry", "combined"]).default("per_entry"),
        lineTemplate: z
          .string()
          .default(
            "{{beskrivelse}} | Dato: {{dato}} | Tidsforbrug: {{tidsforbrug}}",
          ),
        // Legacy fields (kept for backwards compatibility)
        autoBook: z.boolean().default(false),
        sendEmail: z.boolean().default(false),
        expectedRecipient: z.string().optional(),
        // What SendInvoiceDialog showed (TimeTrack's own PDF totals). The
        // server rebuilds it under the export lock and refuses the send when
        // it changed. Dinero may still compute its own VAT on the lines.
        expectedInvoice: reviewedInvoiceSchema.optional(),
        ...exportAnswersInput,
      }),
    )
    .use(async ({ ctx, input, next }) => {
      const booking: ExportBooking = {};
      const result = await withInvoiceExportLock(
        input.invoiceId,
        ctx.session.user.id,
        ctx.orgId,
        (db, lockPid) =>
          next({ ctx: { invoiceExportDb: db, lockPid, booking } }),
      );
      await followExport(ctx.db, input.invoiceId, booking);
      return result;
    })
    .mutation(async ({ ctx, input }) => {
      const db = ctx.invoiceExportDb;
      const userId = ctx.session.user.id;

      const user = await db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const dinero = await getDineroClient(db, userId);

      // Get the invoice with client and time entries — verify ownership to prevent IDOR
      const invoice = await db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.invoiceId),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
        with: {
          client: true,
          lines: true,
          timeEntries: {
            with: {
              project: true,
              prepaidPackage: true,
            },
          },
        },
      });

      if (!invoice) {
        throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
      }

      const { dineroInvoiceGuid } = invoice;
      if (dineroInvoiceGuid) {
        let isDeleted = false;
        const refusal = await alreadyExported("dinero", invoice, async () => {
          const exported = await dinero.getVoucher(
            dineroInvoiceGuid,
            invoice.kind === "credit_note" ? "creditNote" : "invoice",
          );
          isDeleted = isDeletedDineroDraft(exported);
          return exported.status === "Draft";
        });
        if (!isDeleted) throw refusal;
        if (
          !(await releaseDeletedDineroDraft(
            db,
            dinero,
            invoice,
            invoice.client,
          ))
        ) {
          throw badRequest(await deletedDraftKept(invoice));
        }
        invoice.dineroInvoiceGuid = null;
      }

      // Normalize Drizzle relation types
      const invoiceClient = Array.isArray(invoice.client)
        ? invoice.client[0]
        : invoice.client;
      if (!invoiceClient) {
        throw badRequest(
          await tr("serverErrors", "integrations.invoiceMissingClient"),
        );
      }
      await assertPricesSet(db, invoice.id, invoice);
      const scope = { userId, orgId: ctx.orgId };
      const plan = await planExport(
        db,
        "dinero",
        invoice,
        invoiceClient,
        scope,
        input,
      );
      const { totals } = plan;
      const kind = plan.isCreditNote ? "creditNote" : "invoice";
      const recipient = invoiceClient.email?.trim() ?? "";
      if (
        input.expectedRecipient !== undefined &&
        input.expectedRecipient.trim() !== recipient
      ) {
        throw badRequest(await tr("serverErrors", "invoices.recipientChanged"));
      }
      const sendsEmail = input.action === "send" || input.sendEmail;
      if (sendsEmail) {
        await assertProviderEmailCanSend(db, "dinero", invoice);
        if (input.expectedInvoice) {
          await assertProviderSendReview(
            db,
            input.expectedInvoice,
            { invoiceId: invoice.id, ...scope },
            recipient,
          );
        }
      }

      try {
        // Ensure client exists in Dinero
        let dineroContactGuid = invoiceClient.dineroId;

        // Settled before anything is created in Dinero
        const creditedExport = plan.isCreditNote
          ? await findCreditedExport({
              db,
              provider: "dinero",
              plan,
              scope,
              answers: input,
              read: () => readDineroOriginal(dinero, plan.original),
            })
          : null;
        const credited = creditedExport?.invoice ?? null;
        const vat = plan.vatCase
          ? await prepareDineroVat(
              dinero,
              plan,
              plan.vatCase,
              invoiceClient,
              {
                choices: user?.accountingVatChoices,
                accountNumber:
                  input.accountNumber ||
                  user?.dineroDefaultAccountNumber ||
                  null,
              },
              credited,
            )
          : null;

        if (!dineroContactGuid) {
          // Dinero refuses a foreign number on a contact in Denmark.
          const foreign = plan.foreign ?? foreignClient(invoiceClient);
          const contactData = convertToDineroContact({
            id: invoiceClient.id,
            name: invoiceClient.name,
            email: invoiceClient.email || undefined,
            phone: invoiceClient.phone || undefined,
            address: invoiceClient.address || undefined,
            city: invoiceClient.city || undefined,
            postalCode: invoiceClient.postalCode || undefined,
            cvrNumber: invoiceClient.cvrNumber || undefined,
            foreign,
          });

          // Try to find existing contact by CVR first (same fix as Billy)
          let dineroContact = vat
            ? vat.contact
            : foreign
              ? await findDineroContact(dinero, foreign, invoiceClient)
              : invoiceClient.cvrNumber
                ? await dinero.findContactByVat(invoiceClient.cvrNumber)
                : await dinero.findContactByReference(invoiceClient.id);

          if (dineroContact) {
            // Found existing contact by CVR — use it
            dineroContactGuid = dineroContact.contactGuid || null;
          } else {
            // Create new contact in Dinero
            dineroContact = await dinero.createContact(contactData);
            dineroContactGuid = dineroContact.contactGuid || null;
          }

          // Update client with Dinero ID
          if (dineroContactGuid) {
            await db
              .update(clients)
              .set({
                dineroId: dineroContactGuid,
                updatedAt: new Date(),
              })
              .where(eq(clients.id, invoice.clientId));
          }
        }

        if (!dineroContactGuid) {
          throw new Error(
            await tr(
              "serverErrors",
              "integrations.dinero.contactCreateFailed",
              { name: invoiceClient.name },
            ),
          );
        }

        if (vat?.contactChanges) {
          await dinero.moveContactAbroad(dineroContactGuid, vat.contactChanges);
        }

        // Resolve account number: per-invoice > user default > Dinero default sales account
        let accountNumber =
          vat?.accountNumber ||
          input.accountNumber ||
          user?.dineroDefaultAccountNumber ||
          undefined;

        if (!accountNumber) {
          try {
            const incomeAccounts = await dinero.getIncomeAccounts();
            const defaultAccount = incomeAccounts.find(
              (a) => a.isDefaultSalesAccount,
            );
            accountNumber = defaultAccount?.accountNumber;
          } catch {
            // Ignore — we'll validate below
          }
        }

        if (!accountNumber) {
          throw badRequest(
            await tr("serverErrors", "integrations.dinero.noAccount"),
          );
        }

        const providerLines = providerInvoiceLines(
          { ...invoice, ...(await withCreditedTime(db, invoice, plan)) },
          {
            lineType: input.lineType,
            describeEntry: (entry, hours) =>
              fillLineTemplate(
                input.lineTemplate,
                entry,
                hours,
                invoiceClient.name,
              ),
          },
        );
        const currentLines = (
          plan.isCreditNote ? negated(providerLines) : providerLines
        ).map(
          (line): DineroProductLine => ({
            // Dinero's field limit is 2000 characters
            description:
              line.description.length > 2000
                ? `${line.description.slice(0, 1997)}...`
                : line.description,
            quantity: line.quantity,
            baseAmountValue: line.unitPrice,
            accountNumber,
            unit: line.unit,
            discount: 0,
            lineType: "Product",
            // The user's products are for ordinary VAT, on another account.
            productGuid: vat?.accountNumber
              ? undefined
              : ((line.prepaid
                  ? user?.dineroProductGuidKlippekort
                  : user?.dineroProductGuidTime) ?? undefined),
          }),
        );
        const { lines: productLines, note: placement } =
          credited && !plan.vatCase
            ? await placeLikeDineroInvoice(dinero, plan, credited, currentLines)
            : { lines: currentLines, note: null };

        // Create invoice in Dinero
        const contactGuid = dineroContactGuid;
        const termsDays = exportTermsDays(invoice, input.paymentTermsDays);
        const { draft, createdNow } = await createDraftOnce<DineroInvoice>({
          db,
          provider: "dinero",
          invoice,
          lockPid: ctx.lockPid,
          checkedAttemptId: input.checkedAttemptId,
          find: async () => {
            const earlier = await dinero.findDraftByReference(
              invoice.invoiceNumber,
              contactGuid,
              kind,
            );
            if (
              earlier &&
              !sameNetAmount(
                productLines.map((l) => ({
                  quantity: l.quantity,
                  price: l.baseAmountValue,
                })),
                earlier.totalExclVat,
              )
            ) {
              throw conflict(
                await tr("serverErrors", "integrations.earlierDraftDiffers", {
                  provider: "Dinero",
                }),
              );
            }
            return earlier;
          },
          ensureLogin: () => dinero.ensureLogin(),
          create: () =>
            dinero.createInvoice(
              {
                contactGuid,
                currency: totals.currency,
                language: "da-DK",
                date: toLocalDateStr(invoice.issueDate),
                ...(plan.isCreditNote
                  ? { creditNoteFor: credited?.guid }
                  : dineroPaymentTerms(termsDays)),
                productLines,
                externalReference: invoice.invoiceNumber || undefined,
                comment: input.contactMessage || undefined,
              },
              kind,
            ),
          // Save external ID immediately — before book/send, so we keep the
          // reference even if those fail or the process dies (the export
          // connection runs in autocommit).
          link: async (created) => {
            if (!created.guid) {
              throw new Error(`Dinero: no guid in ${responseFields(created)}`);
            }
            await db
              .update(invoices)
              .set({
                dineroInvoiceGuid: created.guid,
                vatSupplyType: plan.supplyType ?? invoice.vatSupplyType,
                updatedAt: new Date(),
              })
              .where(eq(invoices.id, input.invoiceId));
          },
        });
        let dineroInvoice = draft;

        let checked: Awaited<ReturnType<typeof checkDraft>> | undefined;
        if (dineroInvoice.guid) {
          // The account the draft lives in: the link to a deleted draft is
          // only released when this same account is connected.
          await logSync(
            db,
            userId,
            "dinero",
            LINK_OPERATION,
            "success",
            0,
            0,
            undefined,
            {
              invoiceId: invoice.id,
              externalId: dineroInvoice.guid,
              accountId: dinero.getOrganizationId(),
              ...followMark(
                addDaysToDateStr(toLocalDateStr(invoice.issueDate), termsDays),
              ),
            },
            invoice.organizationId,
          );
          const draftGuid = dineroInvoice.guid;
          checked = await checkDraft({
            db,
            provider: "dinero",
            invoice,
            userId,
            externalId: draftGuid,
            plan,
            reversed: creditedExport?.reversed,
            createdNow,
            read: async () => {
              const read = await dinero.getVoucher(draftGuid, kind);
              return {
                ...readDineroInvoice(read),
                isCreditNote:
                  plan.isCreditNote &&
                  (!credited || read.creditNoteFor === credited.guid),
                placedRight:
                  !vat?.accountNumber ||
                  read.productLines.every(
                    (line) => line.accountNumber === vat.accountNumber,
                  ),
              };
            },
            remove: () => dinero.deleteVoucher(draftGuid, kind),
          });
        }

        // Handle action: book or send (with legacy compat)
        const shouldBook =
          input.action === "book" || input.action === "send" || input.autoBook;
        const shouldSend = input.action === "send" || input.sendEmail;

        const { guid, timestamp } = dineroInvoice;
        if (shouldBook && guid && timestamp) {
          dineroInvoice = await bookDraft(
            "dinero",
            invoice,
            () => dinero.bookInvoice(guid, timestamp, kind),
            sendsEmail,
          );
          ctx.booking.booked = checked && {
            link: { provider: "dinero", externalId: guid },
            externalId: guid,
            // Dinero does not answer a booking with the payment terms.
            there: checked.read,
          };
        }

        const externalId = dineroInvoice.guid;
        const emailSent = shouldSend && Boolean(externalId && recipient);
        if (emailSent && externalId) {
          const subject = plan.isCreditNote
            ? await tr("serverErrors", "integrations.creditNote.emailSubject", {
                number: invoice.invoiceNumber,
              })
            : undefined;
          await sendProviderInvoiceEmail(
            db,
            invoice,
            "dinero",
            externalId,
            () =>
              dinero.sendInvoice(
                externalId,
                recipient,
                subject,
                undefined,
                kind,
              ),
          );
        }

        await logSync(
          db,
          userId,
          "dinero",
          "export_invoice",
          "success",
          1,
          0,
          undefined,
          {
            invoiceId: input.invoiceId,
            dineroInvoiceGuid: externalId,
            externalId,
            emailSent,
          },
          invoice.organizationId,
        );

        return {
          success: true,
          dineroInvoiceGuid: dineroInvoice.guid,
          invoiceNumber: dineroInvoice.number,
          status: dineroInvoice.status,
          message: await tr(
            "serverErrors",
            plan.isCreditNote
              ? "integrations.dinero.creditNoteExported"
              : "integrations.dinero.invoiceExported",
          ),
          /** Where a credit note was booked, and any rounding difference let through. */
          note: joinNotes(placement, checked?.note),
        };
      } catch (error) {
        await logFailedExport(
          db,
          userId,
          "dinero",
          "export_invoice",
          "error",
          0,
          1,
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "common.unknownError"),
          { invoiceId: input.invoiceId, uncertain: mayHaveSucceeded(error) },
          invoice.organizationId,
        );
        if (error instanceof DraftUncertainError) {
          throw conflict(error.message);
        }
        if (error instanceof ProviderEmailUncertainError) {
          throw conflict(
            await tr("serverErrors", "invoices.providerEmailUncertain"),
          );
        }
        throw error;
      }
    }),

  // Sync Dinero invoice status
  syncDineroInvoiceStatus: moduleWriteNoSubProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const dinero = await getDineroClient(ctx.db, userId);

      // Get the invoice — verify ownership to prevent IDOR
      const invoice = await ctx.db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.invoiceId),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
        with: { client: { columns: { dineroId: true, updatedAt: true } } },
      });

      if (!invoice) {
        throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);

      if (!invoice.dineroInvoiceGuid) {
        throw badRequest(
          await tr("serverErrors", "integrations.dinero.invoiceNotExported"),
        );
      }

      const status = await dinero.getInvoiceStatus(
        invoice.dineroInvoiceGuid,
        invoice.kind === "credit_note" ? "creditNote" : "invoice",
        invoice,
      );
      if (status.isDeletedDraft) {
        if (
          !(await releaseDeletedDineroDraft(
            ctx.db,
            dinero,
            invoice,
            invoice.client,
          ))
        ) {
          throw badRequest(await deletedDraftKept(invoice));
        }
        return { dineroStatus: "Deleted", isPaid: false };
      }

      await applyProviderStatus(
        ctx.db,
        { provider: "dinero", externalId: invoice.dineroInvoiceGuid },
        invoice,
        status,
      );

      return {
        dineroStatus: status.status,
        isPaid: status.isPaid,
      };
    }),

  // ===== E-CONOMIC INTEGRATION =====

  // Test e-conomic connection
  testEconomicConnection: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user?.economicAppSecretToken || !user?.economicAgreementGrantToken) {
      return {
        connected: false,
        unavailable: false,
        message: await tr("serverErrors", "integrations.economic.noTokens"),
      };
    }

    try {
      const appSecret = getApiKey(user.economicAppSecretToken);
      const agreementGrant = getApiKey(user.economicAgreementGrantToken);

      if (!appSecret || !agreementGrant) {
        return {
          connected: false,
          unavailable: false,
          message: await tr(
            "serverErrors",
            "integrations.economic.decryptFailed",
          ),
        };
      }

      const economic = new EconomicIntegration(appSecret, agreementGrant);
      return await connectionAnswer(
        ctx.db,
        userId,
        "economic",
        await economic.testConnection(),
      );
    } catch (error) {
      return {
        connected: false,
        unavailable: false,
        message:
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "integrations.unknownErrorOccurred"),
      };
    }
  }),

  // Import customers from e-conomic
  importEconomicCustomers: subscribedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user?.economicAppSecretToken || !user?.economicAgreementGrantToken) {
      throw badRequest(
        await tr("serverErrors", "integrations.economic.noTokens"),
      );
    }

    const appSecret = getApiKey(user.economicAppSecretToken);
    const agreementGrant = getApiKey(user.economicAgreementGrantToken);

    if (!appSecret || !agreementGrant) {
      throw new Error(
        await tr("serverErrors", "integrations.economic.decryptFailed"),
      );
    }

    const economic = new EconomicIntegration(appSecret, agreementGrant);
    const result = { customers: await economic.getAllCustomers() };

    const known = await loadKnownEconomicCustomers(ctx.db, {
      userId,
      orgId: ctx.orgId,
    });
    const isAlreadyImported = known.has;

    const importedCount = result.customers.filter(isAlreadyImported).length;

    return {
      count: result.customers.length,
      importedCount,
      capacity: await clientCapacity(ctx.db, importScope(ctx)),
      customers: result.customers.map((c) => ({
        customerNumber: c.customerNumber,
        name: c.name,
        email: c.email,
        phone: c.telephoneAndFaxNumber,
        cvr: c.corporateIdentificationNumber,
        alreadyImported: isAlreadyImported(c),
      })),
    };
  }),

  // Sync e-conomic customers to TimeTrack
  syncEconomicToTimeTrack: moduleWriteNoSubProcedure("clients")
    .input(
      z.object({
        customerNumbers: z.array(z.number()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      if (!user?.economicAppSecretToken || !user?.economicAgreementGrantToken) {
        throw badRequest(
          await tr("serverErrors", "integrations.economic.noTokens"),
        );
      }

      const appSecret = getApiKey(user.economicAppSecretToken);
      const agreementGrant = getApiKey(user.economicAgreementGrantToken);

      if (!appSecret || !agreementGrant) {
        throw new Error(
          await tr("serverErrors", "integrations.economic.decryptFailed"),
        );
      }

      const economic = new EconomicIntegration(appSecret, agreementGrant);
      const customers = await economic.getAllCustomers();

      // Filter to only selected customers
      const selectedCustomers = customers.filter((c) =>
        input.customerNumbers.includes(c.customerNumber || 0),
      );

      const { imported, existing: skipped } = await createContactClients(
        ctx,
        "e-conomic",
        selectedCustomers.map((customer) => ({
          name: customer.name,
          email: customer.email || null,
          phone: customer.telephoneAndFaxNumber || null,
          company: customer.name,
          address: customer.address || null,
          city: customer.city || null,
          postalCode: customer.zip || null,
          country: customer.country || "Danmark",
          cvrNumber: economicCustomerCvr(customer),
          economicCustomerNumber: customer.customerNumber || null,
          isActive: true,
          isArchived: false,
        })),
        {
          identify: (c) => [
            !!c.economicCustomerNumber && `id:${c.economicCustomerNumber}`,
            cvrKey(c.cvrNumber),
          ],
        },
      );

      return { imported, skipped, total: selectedCustomers.length };
    }),

  // Get e-conomic layouts (for invoice formatting)
  getEconomicLayouts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    const appSecret = getApiKey(user?.economicAppSecretToken || null);
    const agreementGrant = getApiKey(user?.economicAgreementGrantToken || null);

    if (!appSecret || !agreementGrant) {
      throw badRequest(
        await tr("serverErrors", "integrations.economic.noTokens"),
      );
    }

    const economic = new EconomicIntegration(appSecret, agreementGrant);
    const layouts = await economic.getLayouts();

    return layouts.map((l) => ({
      layoutNumber: l.layoutNumber,
      name: l.name,
    }));
  }),

  // Get e-conomic payment terms
  getEconomicPaymentTerms: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    const appSecret = getApiKey(user?.economicAppSecretToken || null);
    const agreementGrant = getApiKey(user?.economicAgreementGrantToken || null);

    if (!appSecret || !agreementGrant) {
      throw badRequest(
        await tr("serverErrors", "integrations.economic.noTokens"),
      );
    }

    const economic = new EconomicIntegration(appSecret, agreementGrant);
    const paymentTerms = await economic.getPaymentTerms();

    return paymentTerms.map((pt) => ({
      paymentTermsNumber: pt.paymentTermsNumber,
      name: pt.name,
      daysOfCredit: pt.daysOfCredit,
    }));
  }),

  getEconomicAgreementInfo: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });
    const appSecret = getApiKey(user?.economicAppSecretToken || null);
    const agreementGrant = getApiKey(user?.economicAgreementGrantToken || null);
    if (!appSecret || !agreementGrant) {
      throw badRequest(
        await tr("serverErrors", "integrations.economic.noTokens"),
      );
    }
    const economic = new EconomicIntegration(appSecret, agreementGrant);
    return withIntegrationErrorHandling(async () => {
      return economic.getAgreementInfo();
    });
  }),

  getEconomicProducts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });
    const appSecret = getApiKey(user?.economicAppSecretToken || null);
    const agreementGrant = getApiKey(user?.economicAgreementGrantToken || null);
    if (!appSecret || !agreementGrant) {
      throw badRequest(
        await tr("serverErrors", "integrations.economic.noTokens"),
      );
    }
    const economic = new EconomicIntegration(appSecret, agreementGrant);
    return withIntegrationErrorHandling(async () => {
      const products = await economic.getProducts();
      return products.map((p) => ({
        productNumber: p.productNumber,
        name: p.name,
        description: p.description,
        salesPrice: p.salesPrice,
      }));
    });
  }),

  getEconomicAccounts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
    });
    const appSecret = getApiKey(user?.economicAppSecretToken || null);
    const agreementGrant = getApiKey(user?.economicAgreementGrantToken || null);
    if (!appSecret || !agreementGrant) {
      throw badRequest(
        await tr("serverErrors", "integrations.economic.noTokens"),
      );
    }
    const economic = new EconomicIntegration(appSecret, agreementGrant);
    return withIntegrationErrorHandling(async () => {
      const accounts = await economic.getRevenueAccounts();
      return accounts.map((a) => ({
        accountNumber: a.accountNumber,
        name: a.name,
        debitCredit: a.debitCredit,
      }));
    });
  }),

  getEconomicProductMapping: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        economicDefaultProductNumber: true,
        economicKlippekortProductNumber: true,
      },
    });
    return {
      defaultProductNumber: user?.economicDefaultProductNumber ?? null,
      klippekortProductNumber: user?.economicKlippekortProductNumber ?? null,
    };
  }),

  setEconomicProductMapping: orgAdminProcedure
    .input(
      z.object({
        defaultProductNumber: z.string().nullable().optional(),
        klippekortProductNumber: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (input.defaultProductNumber !== undefined) {
        updates.economicDefaultProductNumber = input.defaultProductNumber;
      }
      if (input.klippekortProductNumber !== undefined) {
        updates.economicKlippekortProductNumber = input.klippekortProductNumber;
      }
      await ctx.db.update(users).set(updates).where(eq(users.id, userId));
      return { success: true };
    }),

  getEconomicLineSettings: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        economicLineType: true,
        economicLineTemplate: true,
        economicDefaultLayoutNumber: true,
        economicDefaultPaymentTermsNumber: true,
      },
    });
    return {
      lineType:
        (user?.economicLineType as "per_entry" | "combined") || "per_entry",
      lineTemplate:
        user?.economicLineTemplate ||
        "{{beskrivelse}} | Dato: {{dato}} | Tidsforbrug: {{tidsforbrug}}",
      defaultLayoutNumber: user?.economicDefaultLayoutNumber ?? null,
      defaultPaymentTermsNumber:
        user?.economicDefaultPaymentTermsNumber ?? null,
    };
  }),

  setEconomicLineSettings: orgAdminProcedure
    .input(
      z.object({
        lineType: z.enum(["per_entry", "combined"]),
        lineTemplate: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await ctx.db
        .update(users)
        .set({
          economicLineType: input.lineType,
          economicLineTemplate: input.lineTemplate,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
      return { success: true };
    }),

  setEconomicDefaultLayout: orgAdminProcedure
    .input(z.object({ layoutNumber: z.number().int().positive().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await ctx.db
        .update(users)
        .set({
          economicDefaultLayoutNumber: input.layoutNumber,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
      return { success: true };
    }),

  setEconomicDefaultPaymentTerms: orgAdminProcedure
    .input(
      z.object({ paymentTermsNumber: z.number().int().positive().nullable() }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await ctx.db
        .update(users)
        .set({
          economicDefaultPaymentTermsNumber: input.paymentTermsNumber,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
      return { success: true };
    }),

  // Export client to e-conomic
  exportClientToEconomic: moduleWriteNoSubProcedure("clients")
    .input(
      z.object({
        clientId: z.string().uuid(),
        customerGroupNumber: z.number().optional(),
        paymentTermsNumber: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const appSecret = getApiKey(user?.economicAppSecretToken || null);
      const agreementGrant = getApiKey(
        user?.economicAgreementGrantToken || null,
      );

      if (!appSecret || !agreementGrant) {
        throw badRequest(
          await tr("serverErrors", "integrations.economic.noTokens"),
        );
      }

      const effectivePaymentTerms =
        input.paymentTermsNumber ??
        user?.economicDefaultPaymentTermsNumber ??
        1;
      const effectiveCustomerGroup = input.customerGroupNumber ?? 1;

      // Get the client — verify ownership to prevent IDOR
      const client = await ctx.db.query.clients.findFirst({
        where: and(
          eq(clients.id, input.clientId),
          ctx.orgId
            ? eq(clients.organizationId, ctx.orgId)
            : eq(clients.userId, userId),
        ),
      });

      if (!client) {
        throw notFound(await tr("serverErrors", "common.clientNotFound"));
      }

      const economic = new EconomicIntegration(appSecret, agreementGrant);

      try {
        // Check if client already exists in e-conomic (by CVR if available)
        let economicCustomer = client.cvrNumber
          ? await economic.findCustomerByCvr(client.cvrNumber)
          : null;

        if (economicCustomer?.customerNumber) {
          // Update existing customer
          economicCustomer = await economic.updateCustomer(
            economicCustomer.customerNumber,
            convertToEconomicCustomer(
              {
                name: client.name,
                email: client.email || undefined,
                phone: client.phone || undefined,
                address: client.address || undefined,
                city: client.city || undefined,
                postalCode: client.postalCode || undefined,
                cvrNumber: client.cvrNumber || undefined,
              },
              {
                customerGroupNumber: effectiveCustomerGroup,
                paymentTermsNumber: effectivePaymentTerms,
                country: countryAbroad(client),
              },
            ),
          );
        } else {
          // Create new customer
          economicCustomer = await economic.createCustomer(
            convertToEconomicCustomer(
              {
                name: client.name,
                email: client.email || undefined,
                phone: client.phone || undefined,
                address: client.address || undefined,
                city: client.city || undefined,
                postalCode: client.postalCode || undefined,
                cvrNumber: client.cvrNumber || undefined,
              },
              {
                customerGroupNumber: effectiveCustomerGroup,
                paymentTermsNumber: effectivePaymentTerms,
                country: countryAbroad(client),
              },
            ),
          );
        }

        // Update client with e-conomic customer number
        await ctx.db
          .update(clients)
          .set({
            economicCustomerNumber: economicCustomer.customerNumber || null,
            updatedAt: new Date(),
          })
          .where(eq(clients.id, input.clientId));

        await logSync(
          ctx.db,
          userId,
          "economic",
          "export_client",
          "success",
          1,
          0,
          undefined,
          {
            clientId: input.clientId,
            economicCustomerNumber: economicCustomer.customerNumber,
          },
        );

        return {
          success: true,
          economicCustomerNumber: economicCustomer.customerNumber,
          message: await tr(
            "serverErrors",
            "integrations.economic.clientExported",
          ),
        };
      } catch (error) {
        await logSync(
          ctx.db,
          userId,
          "economic",
          "export_client",
          "error",
          0,
          1,
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "common.unknownError"),
          { clientId: input.clientId },
        );
        throw error;
      }
    }),

  // Export invoice to e-conomic
  exportInvoiceToEconomic: moduleWriteNoSubProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        paymentTermsNumber: z.number().optional(),
        layoutNumber: z.number().optional(),
        productNumber: z.string().optional(),
        autoBook: z.boolean().default(false),
        lineType: z.enum(["per_entry", "combined"]).optional(),
        ...exportAnswersInput,
      }),
    )
    .use(async ({ ctx, input, next }) => {
      const booking: ExportBooking = {};
      const result = await withInvoiceExportLock(
        input.invoiceId,
        ctx.session.user.id,
        ctx.orgId,
        (db, lockPid) =>
          next({ ctx: { invoiceExportDb: db, lockPid, booking } }),
      );
      await followExport(ctx.db, input.invoiceId, booking);
      return result;
    })
    .mutation(async ({ ctx, input }) => {
      const db = ctx.invoiceExportDb;
      const userId = ctx.session.user.id;

      const user = await db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const appSecret = getApiKey(user?.economicAppSecretToken || null);
      const agreementGrant = getApiKey(
        user?.economicAgreementGrantToken || null,
      );

      if (!appSecret || !agreementGrant) {
        throw badRequest(
          await tr("serverErrors", "integrations.economic.noTokens"),
        );
      }

      const effectivePaymentTerms =
        input.paymentTermsNumber ?? user?.economicDefaultPaymentTermsNumber;
      if (!effectivePaymentTerms) {
        throw badRequest(
          await tr("serverErrors", "integrations.economic.paymentTermsMissing"),
        );
      }
      const effectiveLayoutNumber =
        input.layoutNumber ?? user?.economicDefaultLayoutNumber ?? undefined;
      const effectiveProductNumber =
        input.productNumber ?? user?.economicDefaultProductNumber ?? undefined;
      const effectiveLineType =
        input.lineType ??
        (user?.economicLineType as "per_entry" | "combined") ??
        "per_entry";

      // Get the invoice with client and time entries — verify ownership to prevent IDOR
      const invoice = await db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.invoiceId),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
        with: {
          client: true,
          lines: true,
          timeEntries: { with: { project: true, prepaidPackage: true } },
        },
      });

      if (!invoice) {
        throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);

      if (invoice.economicInvoiceNumber || invoice.economicDraftInvoiceNumber) {
        const { economicInvoiceNumber, economicDraftInvoiceNumber } = invoice;
        throw await alreadyExported("economic", invoice, async () => {
          if (economicInvoiceNumber || !economicDraftInvoiceNumber)
            return false;
          // A booked draft is gone, and e-conomic answers 404.
          await new EconomicIntegration(
            appSecret,
            agreementGrant,
          ).getDraftInvoice(economicDraftInvoiceNumber);
          return true;
        });
      }

      // Normalize Drizzle relation types
      const invoiceClient = Array.isArray(invoice.client)
        ? invoice.client[0]
        : invoice.client;
      if (!invoiceClient) {
        throw badRequest(
          await tr("serverErrors", "integrations.invoiceMissingClient"),
        );
      }

      await assertPricesSet(db, invoice.id, invoice);
      const scope = { userId, orgId: ctx.orgId };
      const plan = await planExport(
        db,
        "economic",
        invoice,
        invoiceClient,
        scope,
        input,
      );
      const { totals } = plan;
      const economic = new EconomicIntegration(appSecret, agreementGrant);

      try {
        // Ensure client exists in e-conomic
        let economicCustomerNumber = invoiceClient.economicCustomerNumber;

        if (!economicCustomerNumber && invoiceClient.cvrNumber) {
          // Genbrug kunden i e-conomic frem for at oprette en dublet
          const existing = await economic.findCustomerByCvr(
            invoiceClient.cvrNumber,
          );
          if (existing?.customerNumber) {
            economicCustomerNumber = existing.customerNumber;
            await ctx.db
              .update(clients)
              .set({ economicCustomerNumber, updatedAt: new Date() })
              .where(eq(clients.id, invoice.clientId));
          }
        }
        const existingCustomer = economicCustomerNumber
          ? await economic.getCustomer(economicCustomerNumber)
          : null;

        // Settled before anything is created in e-conomic
        const creditedExport = plan.isCreditNote
          ? await findCreditedExport({
              db,
              provider: "economic",
              plan,
              scope,
              answers: input,
              read: () =>
                readEconomicOriginal(
                  economic,
                  plan.original,
                  economicCustomerNumber,
                ),
            })
          : null;
        const credited = creditedExport?.invoice ?? null;
        const originalVat =
          credited && followsOriginal(plan)
            ? await economicPlaceOf(economic, plan, credited)
            : null;
        const vatOption =
          originalVat ??
          (plan.vatCase
            ? await pickEconomicVat(economic, plan.vatCase, {
                choices: user?.accountingVatChoices,
                productNumber: effectiveProductNumber,
                zoneNumber: existingCustomer?.vatZone.vatZoneNumber ?? 1,
              })
            : null);
        if (
          !originalVat &&
          plan.vatCase?.startsWith("eu_") &&
          existingCustomer &&
          !isSameVatNumber(existingCustomer.vatNumber, invoiceClient.cvrNumber)
        ) {
          throw badRequest(
            await tr("serverErrors", "integrations.vat.customerNumberMissing", {
              provider: "e-conomic",
            }),
          );
        }

        const source = {
          ...invoice,
          ...(await withCreditedTime(db, invoice, plan)),
        };
        const totalHours = source.timeEntries.length
          ? await tr("serverErrors", "integrations.economic.consultingLine", {
              hours: "{hours}",
            })
          : "";
        const providerLines = providerInvoiceLines(source, {
          lineType: effectiveLineType,
          describeEntry: (entry, hours) =>
            entry.description ||
            syncT("integrations.economic.consultingHours", {
              hours: hours.toFixed(2),
            }),
          describeCombined: (hours) =>
            totalHours.replace("{hours}", hours.toFixed(1)),
        });

        const productNumber =
          vatOption?.productNumber ?? effectiveProductNumber;
        // An ordinary credit note is placed like its invoice further down.
        const isPlacedLikeInvoice = !!credited && !plan.vatCase;
        let prepaidProductNumber = productNumber;
        const chosenPrepaid = user?.economicKlippekortProductNumber;
        if (
          chosenPrepaid &&
          !originalVat &&
          providerLines.some((line) => line.prepaid)
        ) {
          if (!isPlacedLikeInvoice) {
            await assertEconomicPrepaidProduct(economic, chosenPrepaid);
          }
          if (
            !vatOption ||
            (await isSameEconomicVat(
              economic,
              [vatOption.productNumber, chosenPrepaid],
              vatOption.zoneNumber,
            ))
          ) {
            prepaidProductNumber = chosenPrepaid;
          }
        }
        const originalPlaces =
          originalVat && credited
            ? creditedPlaces(providerLines, bookedEconomicLines(credited))
            : null;

        if (!economicCustomerNumber) {
          // Auto-create client in e-conomic
          const economicCustomer = await economic.createCustomer(
            convertToEconomicCustomer(
              {
                name: invoiceClient.name,
                email: invoiceClient.email || undefined,
                phone: invoiceClient.phone || undefined,
                address: invoiceClient.address || undefined,
                city: invoiceClient.city || undefined,
                postalCode: invoiceClient.postalCode || undefined,
                cvrNumber: invoiceClient.cvrNumber || undefined,
              },
              {
                customerGroupNumber: 1,
                paymentTermsNumber:
                  user?.economicDefaultPaymentTermsNumber ?? 1,
                vatZoneNumber: vatOption?.zoneNumber,
                country: countryAbroad(invoiceClient),
              },
            ),
          );
          economicCustomerNumber = economicCustomer.customerNumber;
          // Save the customer number back to our DB
          await db
            .update(clients)
            .set({ economicCustomerNumber, updatedAt: new Date() })
            .where(eq(clients.id, invoiceClient.id));
        }

        const currentLines = providerLines.map(
          (line, index): EconomicInvoiceLine => {
            const place =
              originalPlaces?.[index] ??
              (line.prepaid ? prepaidProductNumber : productNumber);
            return {
              lineNumber: index + 1,
              // e-conomic's field limit is 2500 characters
              description:
                line.description.length > 2500
                  ? `${line.description.slice(0, 2497)}...`
                  : line.description,
              // A credit note is a draft with a negative amount. The price stays
              // positive, so it reads as units given back.
              ...(plan.isCreditNote && line.unitPrice < 0
                ? { quantity: -line.quantity, unitNetPrice: -line.unitPrice }
                : { quantity: line.quantity, unitNetPrice: line.unitPrice }),
              product: place ? { productNumber: place } : undefined,
            };
          },
        );

        // A draft must carry its recipient and a layout; e-conomic does not
        // take them from the customer by itself.
        const customer =
          existingCustomer ??
          (await economic.getCustomer(economicCustomerNumber));
        const currentZone =
          vatOption?.zoneNumber ?? customer.vatZone.vatZoneNumber;
        const {
          lines,
          zoneNumber,
          note: placement,
        } = isPlacedLikeInvoice
          ? await placeLikeEconomicInvoice(
              economic,
              plan,
              credited,
              currentLines,
              currentZone,
            )
          : { lines: currentLines, zoneNumber: currentZone, note: null };
        const usedProducts = new Set(
          lines.map((line) => line.product?.productNumber),
        );
        if (
          isPlacedLikeInvoice &&
          chosenPrepaid &&
          usedProducts.has(chosenPrepaid)
        ) {
          await assertEconomicPrepaidProduct(economic, chosenPrepaid);
        }
        const layoutNumber =
          effectiveLayoutNumber ??
          customer.layout?.layoutNumber ??
          (await economic.getLayouts())[0]?.layoutNumber;

        const draft: Partial<EconomicInvoice> = {
          customer: {
            customerNumber: economicCustomerNumber,
          },
          currency: totals.currency,
          date: toLocalDateStr(invoice.issueDate),
          dueDate: invoice.dueDate
            ? toLocalDateStr(invoice.dueDate)
            : undefined,
          paymentTerms: {
            paymentTermsNumber: effectivePaymentTerms,
          },
          recipient: {
            name: customer.name,
            address: customer.address,
            zip: customer.zip,
            city: customer.city,
            country: originalVat
              ? credited?.recipient?.country
              : plan.foreign
                ? invoiceClient.country
                : customer.country,
            vatZone: { vatZoneNumber: zoneNumber },
          },
          layout: layoutNumber ? { layoutNumber } : undefined,
          lines,
          // A placeholder number changes when the invoice is issued.
          references: isDraftInvoiceNumber(invoice.invoiceNumber)
            ? undefined
            : { other: invoice.invoiceNumber },
          ...(plan.isCreditNote && {
            // e-conomic has no field for the credited invoice.
            notes: {
              heading: await tr(
                "serverErrors",
                "integrations.creditNote.heading",
              ),
              textLine1: await tr(
                "serverErrors",
                credited
                  ? "integrations.economic.creditsBooked"
                  : "integrations.economic.credits",
                {
                  number: plan.original?.invoiceNumber ?? "",
                  booked: String(credited?.bookedInvoiceNumber ?? ""),
                },
              ),
            },
            // The invoice's own rate, so the two cancel out in kroner too.
            exchangeRate:
              totals.currency === "DKK" ? undefined : credited?.exchangeRate,
          }),
        };

        const customerNumber = economicCustomerNumber;
        const { draft: economicInvoice, createdNow } =
          await createDraftOnce<EconomicInvoice>({
            db,
            provider: "economic",
            invoice,
            lockPid: ctx.lockPid,
            checkedAttemptId: input.checkedAttemptId,
            find: async () =>
              draft.references?.other
                ? findEarlierEconomicDraft(
                    economic,
                    draft.references.other,
                    customerNumber,
                  )
                : null,
            create: async () =>
              economic.createDraftInvoice(
                invoice.id,
                draft,
                await countRemovedDrafts(db, "economic", invoice),
              ),
            // Save external ID immediately — before booking, so we keep the reference even if booking fails
            link: async (created) => {
              if (!created.draftInvoiceNumber) {
                throw new Error(
                  `e-conomic: no draft number in ${responseFields(created)}`,
                );
              }
              await db
                .update(invoices)
                .set({
                  economicDraftInvoiceNumber: created.draftInvoiceNumber,
                  vatSupplyType: plan.supplyType ?? invoice.vatSupplyType,
                  updatedAt: new Date(),
                })
                .where(eq(invoices.id, input.invoiceId));
            },
          });

        let checked: Awaited<ReturnType<typeof checkDraft>> | undefined;
        if (economicInvoice.draftInvoiceNumber) {
          const draftNumber = economicInvoice.draftInvoiceNumber;
          await logSync(
            db,
            userId,
            "economic",
            LINK_OPERATION,
            "success",
            0,
            0,
            undefined,
            {
              invoiceId: invoice.id,
              externalId: draftNumber,
              ...followMark(draft.dueDate),
            },
            invoice.organizationId,
          );
          checked = await checkDraft({
            db,
            provider: "economic",
            invoice,
            userId,
            externalId: draftNumber,
            plan,
            reversed: creditedExport?.reversed,
            createdNow,
            read: async () => {
              const read = await economic.getDraftInvoice(draftNumber);
              return {
                amounts: economicAmounts(read),
                dueDate: readDueDate(read.dueDate),
                placedRight:
                  !vatOption ||
                  (read.recipient?.vatZone.vatZoneNumber ===
                    vatOption.zoneNumber &&
                    read.lines.every((line) =>
                      usedProducts.has(line.product?.productNumber),
                    )),
              };
            },
            remove: () => economic.deleteDraftInvoice(draftNumber),
          });
        }

        let bookedInvoiceNumber: number | undefined;

        // Auto-book if requested
        const { draftInvoiceNumber } = economicInvoice;
        if (input.autoBook && draftInvoiceNumber) {
          const bookedInvoice = await bookDraft("economic", invoice, () =>
            economic.bookDraftInvoice(invoice.id, draftInvoiceNumber),
          );
          ctx.booking.booked = checked && {
            link: {
              provider: "economic",
              draftNumber: draftInvoiceNumber,
              bookedNumber: null,
            },
            externalId: draftInvoiceNumber,
            // Worked out by e-conomic from the payment terms, not ours.
            there: {
              ...checked.read,
              dueDate:
                readDueDate(bookedInvoice.dueDate) ?? checked.read.dueDate,
            },
          };
          bookedInvoiceNumber = bookedInvoice.bookedInvoiceNumber;

          if (bookedInvoiceNumber) {
            await saveEconomicBookedNumber(
              db,
              { ...invoice, economicDraftInvoiceNumber: draftInvoiceNumber },
              bookedInvoiceNumber,
            );
          }
        }

        await logSync(
          db,
          userId,
          "economic",
          "export_invoice",
          "success",
          1,
          0,
          undefined,
          {
            invoiceId: input.invoiceId,
            draftInvoiceNumber: economicInvoice.draftInvoiceNumber,
            bookedInvoiceNumber,
          },
          invoice.organizationId,
        );

        return {
          success: true,
          draftInvoiceNumber: economicInvoice.draftInvoiceNumber,
          bookedInvoiceNumber,
          message: await tr(
            "serverErrors",
            `integrations.economic.${plan.isCreditNote ? "creditNote" : "invoice"}${bookedInvoiceNumber ? "Booked" : "DraftCreated"}`,
          ),
          /** Where a credit note was booked, and any rounding difference let through. */
          note: joinNotes(placement, checked?.note),
        };
      } catch (error) {
        await logFailedExport(
          db,
          userId,
          "economic",
          "export_invoice",
          "error",
          0,
          1,
          error instanceof Error
            ? error.message
            : await tr("serverErrors", "common.unknownError"),
          { invoiceId: input.invoiceId, uncertain: mayHaveSucceeded(error) },
          invoice.organizationId,
        );
        if (error instanceof DraftUncertainError) {
          throw conflict(error.message);
        }
        throw error;
      }
    }),

  // Sync e-conomic invoice status
  syncEconomicInvoiceStatus: moduleWriteNoSubProcedure("invoices")
    .input(
      z.object({
        invoiceId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const appSecret = getApiKey(user?.economicAppSecretToken || null);
      const agreementGrant = getApiKey(
        user?.economicAgreementGrantToken || null,
      );

      if (!appSecret || !agreementGrant) {
        throw badRequest(
          await tr("serverErrors", "integrations.economic.noTokens"),
        );
      }

      // Get the invoice — verify ownership to prevent IDOR
      const invoice = await ctx.db.query.invoices.findFirst({
        where: and(
          eq(invoices.id, input.invoiceId),
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
        ),
        with: { client: { columns: { economicCustomerNumber: true } } },
      });

      if (!invoice) {
        throw notFound(await tr("serverErrors", "common.invoiceNotFound"));
      }
      await assertClientAccess(ctx.db, userId, ctx.orgId, invoice.clientId);

      if (
        !invoice.economicInvoiceNumber &&
        !invoice.economicDraftInvoiceNumber
      ) {
        throw badRequest(
          await tr("serverErrors", "integrations.economic.invoiceNotExported"),
        );
      }

      const economic = new EconomicIntegration(appSecret, agreementGrant);
      const { booked } = await syncEconomicInvoice(ctx.db, economic, invoice);

      return {
        /** False while it is a draft in e-conomic, or cannot be identified. */
        isBooked: !!booked,
        isPaid: booked?.isPaid ?? false,
      };
    }),

  // Get sync history — only returns meaningful entries (not no-op cron runs)
  // Samlet integrationssundhed (#169): "virker mine integrationer?"
  // besvares et sted — status, sidste sync og seneste fejl pr. forbindelse.
  getHealthOverview: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    // Fallback-scope: historiske logs er ikke org-stemplede (logSync
    // stempler først fra nu), så vis org-stemplede ELLER kalderens egne.
    const logScope = ctx.orgId
      ? or(
          eq(integrationSyncLogs.organizationId, ctx.orgId),
          eq(integrationSyncLogs.userId, userId),
        )
      : eq(integrationSyncLogs.userId, userId);
    const meaningful = or(
      gt(integrationSyncLogs.itemsProcessed, 0),
      gt(integrationSyncLogs.itemsFailed, 0),
      eq(integrationSyncLogs.status, "error"),
    );

    const latestLog = (type: string) =>
      ctx.db.query.integrationSyncLogs.findFirst({
        where: and(
          logScope,
          eq(integrationSyncLogs.integrationType, type),
          // Loginnets tilstand vises for sig (needsAction).
          ne(integrationSyncLogs.operation, CONNECTION_OPERATION),
          meaningful,
        ),
        orderBy: (logs, { desc: d }) => [d(logs.createdAt)],
        columns: {
          status: true,
          operation: true,
          errorMessage: true,
          createdAt: true,
          itemsProcessed: true,
          itemsFailed: true,
        },
      });

    const [
      user,
      billyLog,
      dineroLog,
      economicLog,
      webhookRows,
      lastFailedDelivery,
      emailIntegration,
      calendars,
      activeApiKeys,
      needsAction,
    ] = await Promise.all([
      ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
        columns: {
          billyApiKey: true,
          dineroApiKey: true,
          dineroOrganizationId: true,
          dineroRefreshToken: true,
          economicAppSecretToken: true,
          economicAgreementGrantToken: true,
        },
      }),
      latestLog("billy"),
      latestLog("dinero"),
      latestLog("economic"),
      ctx.db.query.outgoingWebhooks.findMany({
        where: ctx.orgId
          ? eq(outgoingWebhooks.organizationId, ctx.orgId)
          : eq(outgoingWebhooks.userId, userId),
        columns: {
          id: true,
          isActive: true,
          disabledReason: true,
          lastDeliveryStatus: true,
          consecutiveFailures: true,
        },
      }),
      ctx.db
        .select({
          eventType: webhookDeliveries.eventType,
          errorMessage: webhookDeliveries.errorMessage,
          createdAt: webhookDeliveries.createdAt,
        })
        .from(webhookDeliveries)
        .innerJoin(
          outgoingWebhooks,
          eq(webhookDeliveries.webhookId, outgoingWebhooks.id),
        )
        .where(
          and(
            ctx.orgId
              ? eq(outgoingWebhooks.organizationId, ctx.orgId)
              : eq(outgoingWebhooks.userId, userId),
            eq(webhookDeliveries.status, "failed"),
          ),
        )
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(1),
      ctx.db.query.emailIntegrations.findFirst({
        where: eq(emailIntegrations.userId, userId),
        columns: {
          syncEnabled: true,
          lastSyncedAt: true,
          lastSyncStatus: true,
          lastSyncError: true,
          consecutiveSyncFailures: true,
        },
      }),
      // Google, Outlook og iCloud; underkalendere deler forælderens login.
      ctx.db.query.calendarConnections.findMany({
        where: and(
          eq(calendarConnections.userId, userId),
          isNull(calendarConnections.parentConnectionId),
        ),
        columns: {
          provider: true,
          providerAccountId: true,
          calendarName: true,
          syncEnabled: true,
          syncError: true,
        },
      }),
      ctx.db.query.apiKeys.findMany({
        where: and(
          ctx.orgId
            ? eq(apiKeys.organizationId, ctx.orgId)
            : eq(apiKeys.userId, userId),
          eq(apiKeys.isRevoked, false),
        ),
        columns: { id: true, lastUsedAt: true },
      }),
      connectionsNeedingAction(ctx.db, userId),
    ]);

    const accounting = [
      {
        provider: "billy" as const,
        connected: !!user?.billyApiKey,
        tokenExpired: needsAction.has("billy"),
        lastSync: billyLog ?? null,
      },
      {
        provider: "dinero" as const,
        connected:
          !!user?.dineroRefreshToken ||
          (!!user?.dineroApiKey && !!user?.dineroOrganizationId),
        // Adgangstokenet lever kort og fornyes af sig selv; det er kun et
        // afvist login, brugeren skal gøre noget ved.
        tokenExpired: needsAction.has("dinero"),
        lastSync: dineroLog ?? null,
      },
      {
        provider: "economic" as const,
        connected:
          !!user?.economicAppSecretToken && !!user?.economicAgreementGrantToken,
        tokenExpired: needsAction.has("economic"),
        lastSync: economicLog ?? null,
      },
    ];

    return {
      accounting,
      webhooks: {
        total: webhookRows.length,
        active: webhookRows.filter((w) => w.isActive).length,
        autoDisabled: webhookRows.filter(
          (w) => !w.isActive && !!w.disabledReason,
        ).length,
        failing: webhookRows.filter(
          (w) => w.isActive && (w.consecutiveFailures ?? 0) > 0,
        ).length,
        lastFailure: lastFailedDelivery[0] ?? null,
      },
      email: emailIntegration
        ? {
            connected: true,
            syncEnabled: emailIntegration.syncEnabled,
            lastSyncedAt: emailIntegration.lastSyncedAt,
            lastSyncStatus: emailIntegration.lastSyncStatus,
            lastSyncError: emailIntegration.lastSyncError,
            consecutiveSyncFailures:
              emailIntegration.consecutiveSyncFailures ?? 0,
          }
        : { connected: false },
      calendars: calendars.map((calendar) => ({
        provider: calendar.provider,
        account: calendar.providerAccountId,
        calendarName: calendar.calendarName,
        // Slået fra med en fejl: loginnet er afvist, og brugeren skal
        // forbinde igen. En fejl alene prøves igen af sig selv.
        needsAction: calendar.syncEnabled === false && !!calendar.syncError,
        error: calendar.syncError,
      })),
      apiKeys: {
        active: activeApiKeys.length,
        lastUsedAt:
          activeApiKeys
            .map((k) => k.lastUsedAt)
            .filter((d): d is Date => !!d)
            .sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
      },
    };
  }),

  getSyncHistory: protectedProcedure
    .input(
      z.object({
        integrationType: z.string().optional(),
        limit: z.number().min(1).max(100).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Filter out no-op entries (cron runs that processed 0 items)
      const meaningfulFilter = or(
        gt(integrationSyncLogs.itemsProcessed, 0),
        gt(integrationSyncLogs.itemsFailed, 0),
        eq(integrationSyncLogs.status, "error"),
      );

      const baseFilter = input.integrationType
        ? and(
            ctx.orgId
              ? eq(integrationSyncLogs.organizationId, ctx.orgId)
              : eq(integrationSyncLogs.userId, userId),
            eq(integrationSyncLogs.integrationType, input.integrationType),
            meaningfulFilter,
          )
        : and(
            ctx.orgId
              ? eq(integrationSyncLogs.organizationId, ctx.orgId)
              : eq(integrationSyncLogs.userId, userId),
            meaningfulFilter,
          );

      return ctx.db.query.integrationSyncLogs.findMany({
        where: baseFilter,
        orderBy: (logs, { desc }) => [desc(logs.createdAt)],
        limit: input.limit,
      });
    }),

  /**
   * The clients in a file before it is imported: which are new, and how many
   * the plan has room for. Creates nothing. A mutation because of the file.
   */
  previewImportClients: moduleWriteProcedure("clients")
    .input(
      z.discriminatedUnion("source", [
        z.object({
          source: z.enum(["clockify", "toggl"]),
          csvContent: z.string(),
          dateFormat: csvDateFormat.optional(),
        }),
        z.object({
          source: z.literal("harvest"),
          csvContent: z.string(),
          billingFilter: z.enum(["all", "unbilled", "billed"]).default("all"),
        }),
        z.object({
          source: z.literal("effihub"),
          customersCSV: z.string(),
          tasksCSV: z.string(),
          prepaidPlansCSV: z.string().nullable(),
          billingFilter: z.enum(["all", "unbilled", "billed"]).default("all"),
        }),
      ]),
    )
    .mutation(async ({ ctx, input }) => {
      let candidates: ImportCandidate[];
      if (input.source === "effihub") {
        const files = parseEffihubFiles(input);
        const inFile = effihubClients(files, input.billingFilter).map(
          (c) => c.client,
        );
        // Time for a client the organisation has is imported, even when the
        // customer file leaves it out. Such a name never creates a client.
        const others = effihubOtherNames(files);
        const preview = await previewImportClients(
          ctx.db,
          importScope(ctx),
          nameCandidates([
            ...inFile,
            ...others.map((name) => ({ key: name, name })),
          ]),
          byName,
        );
        return {
          ...preview,
          newClients: preview.newClients.filter(
            (c) => !others.includes(c.name),
          ),
        };
      } else {
        let entries: Array<{ client: string; project: string }>;
        if (input.source === "harvest") {
          entries = (await readHarvest(input)).filter((e) =>
            matchesBillingFilter(input.billingFilter, e.isBilled),
          );
        } else {
          entries = await (input.source === "clockify"
            ? readClockify(input)
            : readToggl(input));
        }
        ({ candidates } = await timeRowClients(entries));
      }
      return previewImportClients(ctx.db, importScope(ctx), candidates, byName);
    }),

  /** As previewImportClients, for tools whose tasks land on one client. */
  previewImportTasks: moduleWriteProcedure("projects")
    .input(
      z.object({ source: z.enum(["trello", "todoist"]), content: z.string() }),
    )
    .mutation(async ({ ctx, input }) => {
      let client: ImportClient;
      if (input.source === "trello") {
        const { projects: lists, tasks: cards } = parseTrelloJSON(
          input.content,
        );
        client = {
          key: "Trello Import",
          name: "Trello Import",
          projects: lists.length,
          tasks: cards.length,
        };
      } else {
        client = {
          key: "Todoist Import",
          name: "Todoist Import",
          projects: 1,
          tasks: parseTodoistCSV(input.content, "Todoist Import").tasks.length,
        };
      }
      return previewImportClients(
        ctx.db,
        importScope(ctx),
        nameCandidates([client]),
        byName,
      );
    }),

  // Import data from Effihub CSV exports
  importEffihub: moduleWriteProcedure("clients")
    .input(
      z.object({
        customersCSV: z.string(),
        usersCSV: z.string().nullable(),
        tasksCSV: z.string(),
        prepaidPlansCSV: z.string().nullable(),
        planTemplatesCSV: z.string().nullable(),
        labelsCSV: z.string().nullable(),
        billingFilter: z.enum(["all", "unbilled", "billed"]).default("all"),
        newClients: newClientsInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Parse all CSV files
      const files = parseEffihubFiles(input);
      const { tasks, prepaidPlans, planLookup: prepaidPlanLookup } = files;
      const usersData = input.usersCSV ? parseEffihubCSV(input.usersCSV) : [];
      const labelsData = input.labelsCSV
        ? parseEffihubCSV(input.labelsCSV)
        : [];

      // Statistics
      let prepaidPackagesImported = 0;
      let timeEntriesImported = 0;
      let timeEntriesBilled = 0;
      let timeEntriesSkipped = 0;
      let timeEntriesFilteredOut = 0;
      let totalHoursImported = 0;

      // Build lookup maps from auxiliary CSV files

      // users.csv → Map<kundeId, {email, name, phone}> (primary contact per customer)
      const userContactMap = new Map<
        string,
        { email: string; name: string; phone: string }
      >();
      for (const user of usersData) {
        const kundeId = sanitizeString(user["Kunde ID"]);
        if (!kundeId) continue;
        // Only store first contact found per customer (primary)
        if (userContactMap.has(kundeId)) continue;
        userContactMap.set(kundeId, {
          email:
            sanitizeString(user["E-mail"]) || sanitizeString(user.Email) || "",
          name:
            sanitizeString(user.Navn) || sanitizeString(user.Brugernavn) || "",
          phone: sanitizeString(user.Telefon) || "",
        });
      }

      // labels.csv → Map<kundeId, string[]> (labels per customer)
      const labelMap = new Map<string, string[]>();
      for (const label of labelsData) {
        const kundeId = sanitizeString(label["Kunde ID"]);
        const labelName =
          sanitizeString(label.Mærkat) ||
          sanitizeString(label.Label) ||
          sanitizeString(label.Navn);
        if (!kundeId || !labelName) continue;
        const existing = labelMap.get(kundeId) || [];
        existing.push(labelName);
        labelMap.set(kundeId, existing);
      }

      // Scan tasks for earliest date per Klippekort ID (for purchaseDate)
      const earliestDateByPrepaid = new Map<string, Date>();
      for (const task of tasks) {
        const klippekortId = sanitizeString(task["Klippekort ID"]);
        const dateString = sanitizeString(task.Dato);
        if (!klippekortId || !dateString) continue;
        const date = parseDanishDate(dateString);
        if (!date) continue;
        const existing = earliestDateByPrepaid.get(klippekortId);
        if (!existing || date < existing) {
          earliestDateByPrepaid.set(klippekortId, date);
        }
      }

      // Step 1: Import clients
      const enriched = new Set<string>();
      const candidates = effihubClients(files, input.billingFilter)
        .flatMap(({ client, rows }) =>
          rows.map((customer, i) => ({
            // Time and klippekort find the client by the first row's key
            client: i ? { ...client, key: `${client.key}\n${i}` } : client,
            customer,
          })),
        )
        .map(({ client, customer }): ImportCandidate => {
          const { name } = client;
          const effihubId = sanitizeString(customer["Kunde ID"]);

          // Build address from parts
          const addressParts = [
            sanitizeString(customer.Adresse),
            sanitizeString(customer.Postnummer),
            sanitizeString(customer.By),
          ].filter(Boolean);

          const address =
            addressParts.length > 0 ? addressParts.join(", ") : null;

          // Determine email and phone — enrich from users.csv if missing
          let email = sanitizeString(customer["E-mail"]) || null;
          let phone = sanitizeString(customer.Telefon) || null;
          const contact = userContactMap.get(effihubId);
          if (!email && contact?.email) {
            email = contact.email;
            enriched.add(client.key);
          }
          if (!phone && contact?.phone) {
            phone = contact.phone;
            enriched.add(client.key);
          }

          // Kundetype: "Firma" → company = name, "Privatperson" → company = null
          const kundeType = sanitizeString(customer.Kundetype);
          const isCompany = kundeType.toLowerCase() !== "privatperson";
          const company = isCompany ? name : null;

          // Build notes from existing notes + labels
          const noteParts: string[] = [];
          const existingNotes = sanitizeString(customer.Noter);
          if (existingNotes) noteParts.push(existingNotes);

          // Add labels (Mærkater) from customer field or labels.csv
          const customerLabels = sanitizeString(customer.Mærkater);
          const csvLabels = labelMap.get(effihubId);
          const allLabels = new Set<string>();
          if (customerLabels) {
            for (const l of customerLabels.split(",")) {
              const trimmed = l.trim();
              if (trimmed) allLabels.add(trimmed);
            }
          }
          if (csvLabels) {
            for (const l of csvLabels) allLabels.add(l);
          }
          if (allLabels.size > 0) {
            noteParts.push(`[Mærkater: ${[...allLabels].join(", ")}]`);
          }

          const notes = noteParts.length > 0 ? noteParts.join("\n") : null;

          return {
            client,
            values: {
              name,
              email,
              phone,
              company,
              address,
              city: sanitizeString(customer.By) || null,
              postalCode: sanitizeString(customer.Postnummer) || null,
              country: "Danmark",
              cvrNumber: sanitizeString(customer["CVR nummer"]) || null,
              notes,
              isActive: true,
              isArchived: false,
            },
          };
        });
      const imported = await createImportClients(
        ctx.db,
        importScope(ctx),
        candidates,
        byName,
        input.newClients,
      );
      logFailedClients("Effihub", imported);
      const omitted = new Set(imported.omitted.map((c) => c.key));
      const clientsEnriched = imported.created.filter((k) =>
        enriched.has(k),
      ).length;

      // Step 2: Import prepaid packages (klippekort)
      const prepaidIdMap = new Map<string, string>(); // Effihub ID -> TimeTrack UUID
      const prepaidRateMap = new Map<string, number>(); // TimeTrack UUID -> timepris

      for (const plan of prepaidPlans) {
        try {
          const effihubId = sanitizeString(plan["Klippekort ID"]);
          const customerName = sanitizeString(plan.Kunde);
          const clips = parseDanishNumber(plan.Klip);
          const clipValue = parseDanishNumber(plan["Klip værdi"]);
          const clipUnit = sanitizeString(plan["Klip enhed"]);
          const usedClips = parseDanishNumber(plan["Klip brugt"]);
          const status = sanitizeString(plan["Klip status"]);

          if (!effihubId || !customerName || clips === 0) continue;
          if (omitted.has(customerName)) continue;

          // Find client by name
          const client = await ctx.db.query.clients.findFirst({
            where: (clients, { and, eq }) =>
              and(
                ctx.orgId
                  ? eq(clients.organizationId, ctx.orgId)
                  : eq(clients.userId, userId),
                eq(clients.name, customerName),
              ),
          });

          if (!client) {
            console.warn(`Client not found for prepaid plan: ${customerName}`);
            continue;
          }

          // Convert clips to hours
          const totalHours = convertClipsToHours(clips, clipValue, clipUnit);
          const usedHours = convertClipsToHours(usedClips, clipValue, clipUnit);
          const remainingHours = totalHours - usedHours;

          const price = parseDanishNumber(plan.Salgspris);

          // Calculate hourly rate
          const hourlyRate = totalHours > 0 ? price / totalHours : 0;

          // Parse expiry date
          const expiryDate = parseDanishDate(plan.Udløbsdato);

          // Use earliest task date as purchaseDate, fallback to now.
          // parseDanishDate giver lokal midnat; gem UTC-midnat på dagen som
          // alle andre dato-som-timestamp-kolonner (copenhagen.ts).
          const earliestTaskDate = earliestDateByPrepaid.get(effihubId);
          const purchaseDate = earliestTaskDate
            ? localDateToEntryDate(earliestTaskDate)
            : new Date();

          // Determine if active
          const isActive =
            status.toLowerCase() === "aktiv" &&
            remainingHours > 0 &&
            !isPrepaidExpired(expiryDate);

          const name =
            sanitizeString(plan["Klippekort navn"]) ||
            `Klippekort - ${customerName}`;

          // Kommentarer → description
          const description = sanitizeString(plan.Kommentarer) || null;

          // Insert prepaid package
          const [newPackage] = await ctx.db
            .insert(prepaidPackages)
            .values({
              userId,
              // Kortet skal kunne findes af træk-kernen i org-konteksten (#1112)
              organizationId: ctx.orgId,
              clientId: client.id,
              name,
              totalHours: totalHours.toFixed(2),
              usedHours: usedHours.toFixed(2),
              remainingHours: remainingHours.toFixed(2),
              hourlyRate: hourlyRate.toFixed(2),
              totalValue: price.toFixed(2),
              purchaseDate,
              expiryDate: expiryDate ? localDateToEntryDate(expiryDate) : null,
              isActive,
              description,
            })
            .returning();

          if (newPackage) {
            prepaidIdMap.set(effihubId, newPackage.id);
            prepaidRateMap.set(newPackage.id, hourlyRate);
            prepaidPackagesImported++;
          }
        } catch (error) {
          console.error("Failed to import prepaid plan:", error);
        }
      }

      // Step 3: Import time entries
      for (const task of tasks) {
        try {
          const row = parseEffihubTimeRow(task, prepaidPlanLookup);
          if (!row) continue;
          const { customerName, klippekortId, hours, date } = row;
          const { isBillable, isBilled } = row;
          const description = sanitizeString(task.Opgavebeskrivelse);
          const taskType = sanitizeString(task["Opgave type"]);
          const taskDetails = sanitizeString(task["Opgave detaljer"]);

          if (hours === 0 || !date) {
            timeEntriesSkipped++;
            continue;
          }
          const filteredOut = !matchesBillingFilter(
            input.billingFilter,
            isBilled,
          );
          if (omitted.has(customerName)) {
            // Counted per client in omittedClients
            if (filteredOut) timeEntriesFilteredOut++;
            continue;
          }

          // Find client by name
          const client = await ctx.db.query.clients.findFirst({
            where: (clients, { and, eq }) =>
              and(
                ctx.orgId
                  ? eq(clients.organizationId, ctx.orgId)
                  : eq(clients.userId, userId),
                eq(clients.name, customerName),
              ),
          });

          if (!client) {
            timeEntriesSkipped++;
            continue;
          }

          // Find prepaid package if klippekort is linked
          const prepaidPackageId =
            klippekortId && klippekortId !== "---"
              ? prepaidIdMap.get(klippekortId)
              : null;

          if (filteredOut) {
            timeEntriesFilteredOut++;
            continue;
          }

          if (isBilled) timeEntriesBilled++;

          // Map Opgave type → source
          let source = "manual";
          const typeLower = taskType.toLowerCase();
          if (typeLower === "stopur") {
            source = "timer";
          }

          // Map Opgave detaljer (HTML) → notes
          const notes = taskDetails ? stripHtmlTags(taskDetails) : null;

          // Uden kundesats mangler satsen; den er ikke aftalt til 0
          const billableRate = client.defaultHourlyRate;

          // Historisk klippekort-tid er allerede med i kortets "Klip brugt",
          // så saldoen røres ikke. Posten og dens usage-række skrives i én
          // transaktion, så posten holdes ude af fakturering og kan
          // refunderes, også når kortet er lukket, udløbet eller opbrugt
          // (#1112).
          await ctx.db.transaction(async (tx) => {
            const [entry] = await tx
              .insert(timeEntries)
              .values({
                userId,
                organizationId: ctx.orgId,
                clientId: client.id,
                projectId: null,
                prepaidPackageId: prepaidPackageId || null,
                description: description || "Importeret fra Effihub",
                notes: notes || null,
                hours: hours.toFixed(2),
                // CSV-datoer bygges lokalt; gem som UTC-midnat uanset proces-TZ (#649)
                date: localDateToEntryDate(date),
                billableRate,
                isBillable,
                isBilled,
                isPrepaid: !!prepaidPackageId,
                isFromTemplate: false,
                source,
              })
              .returning({ id: timeEntries.id });

            if (prepaidPackageId) {
              const rate = prepaidRateMap.get(prepaidPackageId) ?? 0;
              await tx.insert(prepaidUsage).values({
                prepaidPackageId,
                timeEntryId: entry.id,
                hoursUsed: hours.toFixed(2),
                valueUsed: (hours * rate).toFixed(2),
              });
            }
          });

          timeEntriesImported++;
          totalHoursImported += hours;
        } catch (error) {
          console.error("Failed to import time entry:", error);
        }
      }

      return {
        clients: imported.created.length,
        clientsEnriched,
        omittedClients: imported.omitted,
        prepaidPackages: prepaidPackagesImported,
        timeEntries: timeEntriesImported,
        timeEntriesBilled,
        timeEntriesSkipped,
        timeEntriesFilteredOut,
        totalHoursImported: Math.round(totalHoursImported * 100) / 100,
      };
    }),

  // ========== External Tool Import ==========

  // Import from Clockify CSV
  importClockify: moduleWriteProcedure("clients")
    .input(
      z.object({
        csvContent: z.string(),
        dateFormat: csvDateFormat.optional(),
        markAllAsBilled: z.boolean().default(false),
        newClients: newClientsInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const entries = await readClockify(input);

      const { candidates, clientNameOf, projectNameOf } =
        await timeRowClients(entries);
      const imported = await createImportClients(
        ctx.db,
        importScope(ctx),
        candidates,
        byName,
        input.newClients,
      );
      logFailedClients("Clockify", imported);
      const omitted = new Set(imported.omitted.map((c) => c.key));
      const projectCache = new Map<string, string>();
      let projectsCreated = 0;
      let timeEntriesImported = 0;
      let timeEntriesBilled = 0;
      let timeEntriesSkipped = 0;
      let totalHoursImported = 0;

      for (const entry of entries) {
        const clientName = clientNameOf(entry);
        if (omitted.has(clientName)) continue;
        try {
          const clientId = imported.ids.get(clientName);
          if (!clientId) {
            timeEntriesSkipped++;
            continue;
          }
          const projectId = await getOrCreateProject(
            ctx.db,
            userId,
            projectNameOf(entry),
            clientId,
            projectCache,
            ctx.orgId,
            () => {
              projectsCreated++;
            },
          );

          // Build notes from Task + Tags
          const noteParts: string[] = [];
          if (entry.task) noteParts.push(`Opgave: ${entry.task}`);
          if (entry.tags) noteParts.push(`Tags: ${entry.tags}`);

          const isBilled = input.markAllAsBilled;

          await ctx.db.insert(timeEntries).values({
            userId,
            organizationId: ctx.orgId,
            clientId,
            projectId,
            description: entry.description || "Importeret fra Clockify",
            notes: noteParts.length > 0 ? noteParts.join("\n") : null,
            hours: entry.hours.toFixed(2),
            date: localDateToEntryDate(entry.date),
            startTime: entry.startTime
              ? localWallClockAsCopenhagen(entry.startTime)
              : null,
            endTime: entry.endTime
              ? localWallClockAsCopenhagen(entry.endTime)
              : null,
            billableRate: entry.billableRate?.toFixed(2) ?? null,
            isBillable: entry.isBillable,
            isBilled,
            source: "import",
          });

          if (isBilled) timeEntriesBilled++;
          timeEntriesImported++;
          totalHoursImported += entry.hours;
        } catch (error) {
          console.error("Clockify import row error:", error);
          timeEntriesSkipped++;
        }
      }

      return {
        clients: imported.created.length,
        omittedClients: imported.omitted,
        projects: projectsCreated,
        timeEntries: timeEntriesImported,
        timeEntriesBilled,
        timeEntriesSkipped,
        totalHoursImported: Math.round(totalHoursImported * 100) / 100,
      };
    }),

  // Import from Toggl Track CSV
  importToggl: moduleWriteProcedure("clients")
    .input(
      z.object({
        csvContent: z.string(),
        dateFormat: csvDateFormat.optional(),
        markAllAsBilled: z.boolean().default(false),
        newClients: newClientsInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const entries = await readToggl(input);

      const { candidates, clientNameOf, projectNameOf } =
        await timeRowClients(entries);
      const imported = await createImportClients(
        ctx.db,
        importScope(ctx),
        candidates,
        byName,
        input.newClients,
      );
      logFailedClients("Toggl", imported);
      const omitted = new Set(imported.omitted.map((c) => c.key));
      const projectCache = new Map<string, string>();
      let projectsCreated = 0;
      let timeEntriesImported = 0;
      let timeEntriesBilled = 0;
      let timeEntriesSkipped = 0;
      let totalHoursImported = 0;

      for (const entry of entries) {
        const clientName = clientNameOf(entry);
        if (omitted.has(clientName)) continue;
        try {
          const clientId = imported.ids.get(clientName);
          if (!clientId) {
            timeEntriesSkipped++;
            continue;
          }
          const projectId = await getOrCreateProject(
            ctx.db,
            userId,
            projectNameOf(entry),
            clientId,
            projectCache,
            ctx.orgId,
            () => {
              projectsCreated++;
            },
          );

          const noteParts: string[] = [];
          if (entry.task) noteParts.push(`Opgave: ${entry.task}`);
          if (entry.tags) noteParts.push(`Tags: ${entry.tags}`);

          const isBilled = input.markAllAsBilled;

          await ctx.db.insert(timeEntries).values({
            userId,
            organizationId: ctx.orgId,
            clientId,
            projectId,
            description: entry.description || "Importeret fra Toggl",
            notes: noteParts.length > 0 ? noteParts.join("\n") : null,
            hours: entry.hours.toFixed(2),
            date: localDateToEntryDate(entry.date),
            startTime: entry.startTime
              ? localWallClockAsCopenhagen(entry.startTime)
              : null,
            endTime: entry.endTime
              ? localWallClockAsCopenhagen(entry.endTime)
              : null,
            billableRate: entry.billableRate?.toFixed(2) ?? null,
            isBillable: entry.isBillable,
            isBilled,
            source: "import",
          });

          if (isBilled) timeEntriesBilled++;
          timeEntriesImported++;
          totalHoursImported += entry.hours;
        } catch (error) {
          console.error("Toggl import row error:", error);
          timeEntriesSkipped++;
        }
      }

      return {
        clients: imported.created.length,
        omittedClients: imported.omitted,
        projects: projectsCreated,
        timeEntries: timeEntriesImported,
        timeEntriesBilled,
        timeEntriesSkipped,
        totalHoursImported: Math.round(totalHoursImported * 100) / 100,
      };
    }),

  // Import from Harvest CSV
  importHarvest: moduleWriteProcedure("clients")
    .input(
      z.object({
        csvContent: z.string(),
        billingFilter: z.enum(["all", "unbilled", "billed"]).default("all"),
        newClients: newClientsInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const allEntries = await readHarvest(input);
      const entries = allEntries.filter((e) =>
        matchesBillingFilter(input.billingFilter, e.isBilled),
      );
      const timeEntriesFilteredOut = allEntries.length - entries.length;

      const { candidates, clientNameOf, projectNameOf } =
        await timeRowClients(entries);
      const imported = await createImportClients(
        ctx.db,
        importScope(ctx),
        candidates,
        byName,
        input.newClients,
      );
      logFailedClients("Harvest", imported);
      const omitted = new Set(imported.omitted.map((c) => c.key));
      const projectCache = new Map<string, string>();
      let projectsCreated = 0;
      let timeEntriesImported = 0;
      let timeEntriesBilled = 0;
      let timeEntriesSkipped = 0;
      let totalHoursImported = 0;

      for (const entry of entries) {
        const clientName = clientNameOf(entry);
        if (omitted.has(clientName)) continue;
        try {
          const clientId = imported.ids.get(clientName);
          if (!clientId) {
            timeEntriesSkipped++;
            continue;
          }
          const projectId = await getOrCreateProject(
            ctx.db,
            userId,
            projectNameOf(entry),
            clientId,
            projectCache,
            ctx.orgId,
            () => {
              projectsCreated++;
            },
          );

          // Harvest-specific: append external URL to notes
          const noteParts: string[] = [];
          if (entry.notes) noteParts.push(entry.notes);
          if (entry.externalUrl)
            noteParts.push(`Ekstern ref: ${entry.externalUrl}`);

          await ctx.db.insert(timeEntries).values({
            userId,
            organizationId: ctx.orgId,
            clientId,
            projectId,
            description: entry.description || "Importeret fra Harvest",
            notes: noteParts.length > 0 ? noteParts.join("\n") : null,
            hours: entry.hours.toFixed(2),
            date: localDateToEntryDate(entry.date),
            billableRate: entry.billableRate?.toFixed(2) ?? null,
            isBillable: entry.isBillable,
            isBilled: entry.isBilled,
            source: "import",
          });

          if (entry.isBilled) timeEntriesBilled++;
          timeEntriesImported++;
          totalHoursImported += entry.hours;
        } catch (error) {
          console.error("Harvest import row error:", error);
          timeEntriesSkipped++;
        }
      }

      return {
        clients: imported.created.length,
        omittedClients: imported.omitted,
        projects: projectsCreated,
        timeEntries: timeEntriesImported,
        timeEntriesBilled,
        timeEntriesSkipped,
        timeEntriesFilteredOut,
        totalHoursImported: Math.round(totalHoursImported * 100) / 100,
      };
    }),

  // Import from Trello JSON
  importTrello: moduleWriteProcedure("projects")
    .input(
      z.object({
        jsonContent: z.string(),
        clientId: z.string().uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const parsed = parseTrelloJSON(input.jsonContent);

      // Resolve client: use provided clientId or create a fallback
      let clientId: string;
      if (input.clientId) {
        // Verify the client belongs to the user/org before linking projects to it
        // (prevent a dangling cross-tenant client reference)
        const client = await ctx.db.query.clients.findFirst({
          where: and(
            eq(clients.id, input.clientId),
            ctx.orgId
              ? eq(clients.organizationId, ctx.orgId)
              : eq(clients.userId, userId),
          ),
          columns: { id: true },
        });
        if (!client) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: await tr("serverErrors", "common.clientNotFound"),
          });
        }
        clientId = input.clientId;
      } else {
        clientId = await collectingClient(ctx, "Trello Import");
      }

      // Create projects (one per Trello list)
      const projectCache = new Map<string, string>(); // listId → projectId
      let projectsCreated = 0;

      for (const proj of parsed.projects) {
        const projectKey = `${clientId}::${proj.name}`;
        const existingProjectCache = new Map<string, string>();
        const projectId = await getOrCreateProject(
          ctx.db,
          userId,
          proj.name,
          clientId,
          existingProjectCache,
          ctx.orgId,
        );
        projectCache.set(proj.listId, projectId);
        if (!existingProjectCache.has(projectKey)) {
          projectsCreated++;
        }
      }

      // Create tasks (cards)
      const cardTaskMap = new Map<string, string>(); // cardId → taskId
      let tasksCreated = 0;
      let tasksSkipped = 0;

      for (const { cardId, task: t } of parsed.tasks) {
        try {
          const projectId = projectCache.get(t.projectListId);
          if (!projectId) {
            tasksSkipped++;
            continue;
          }

          const [newTask] = await ctx.db
            .insert(tasks)
            .values({
              userId,
              organizationId: ctx.orgId,
              title: t.title,
              description: t.description || null,
              projectId,
              clientId,
              status: t.status,
              deadline: t.deadline,
              sourceType: "import",
            })
            .returning({ id: tasks.id });

          if (newTask) {
            cardTaskMap.set(cardId, newTask.id);
            tasksCreated++;
          }
        } catch (error) {
          console.error("Trello task import error:", error);
          tasksSkipped++;
        }
      }

      // Create subtasks (checklist items)
      let subtasksCreated = 0;

      for (const { parentCardId, subtask } of parsed.subtasks) {
        try {
          const parentTaskId = cardTaskMap.get(parentCardId);
          if (!parentTaskId) continue;

          // Use the same project as parent
          const parentTask = parsed.tasks.find(
            (t) => t.cardId === parentCardId,
          );
          const projectId = parentTask
            ? projectCache.get(parentTask.task.projectListId)
            : null;

          await ctx.db.insert(tasks).values({
            userId,
            organizationId: ctx.orgId,
            title: subtask.title,
            parentTaskId,
            projectId: projectId || null,
            clientId,
            status: subtask.status,
            sourceType: "import",
          });

          subtasksCreated++;
        } catch (error) {
          console.error("Trello subtask import error:", error);
        }
      }

      return {
        projects: projectsCreated,
        tasks: tasksCreated,
        subtasks: subtasksCreated,
        tasksSkipped,
      };
    }),

  // Import from Todoist CSV
  importTodoist: moduleWriteProcedure("projects")
    .input(
      z.object({
        csvContent: z.string(),
        projectName: z.string().default("Todoist Import"),
        clientId: z.string().uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const parsed = parseTodoistCSV(input.csvContent, input.projectName);

      // Resolve client
      let clientId: string;
      if (input.clientId) {
        // Verify the client belongs to the user/org before linking projects to it
        // (prevent a dangling cross-tenant client reference)
        const client = await ctx.db.query.clients.findFirst({
          where: and(
            eq(clients.id, input.clientId),
            ctx.orgId
              ? eq(clients.organizationId, ctx.orgId)
              : eq(clients.userId, userId),
          ),
          columns: { id: true },
        });
        if (!client) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: await tr("serverErrors", "common.clientNotFound"),
          });
        }
        clientId = input.clientId;
      } else {
        clientId = await collectingClient(ctx, "Todoist Import");
      }

      // Create project
      const projectCache = new Map<string, string>();
      const projectId = await getOrCreateProject(
        ctx.db,
        userId,
        parsed.projectName,
        clientId,
        projectCache,
        ctx.orgId,
      );
      let projectsCreated = projectCache.size === 0 ? 0 : 1;
      // If project already existed, the cache will have been populated by getOrCreateProject
      // Count it as created only if it was actually new
      const existingCheck = await ctx.db.query.projects.findFirst({
        where: (p, { and: andOp, eq: eqOp }) =>
          andOp(eqOp(p.userId, userId), eqOp(p.name, parsed.projectName)),
      });
      projectsCreated = existingCheck ? 0 : 1;

      // Process tasks using indent-based hierarchy
      // Stack tracks { indent, taskId } for parent resolution
      const stack: { indent: number; taskId: string }[] = [];
      let tasksCreated = 0;
      let subtasksCreated = 0;
      let tasksSkipped = 0;

      for (const t of parsed.tasks) {
        try {
          // Pop stack until we find a parent with lower indent
          while (
            stack.length > 0 &&
            stack[stack.length - 1].indent >= t.indent
          ) {
            stack.pop();
          }

          const parentTaskId =
            stack.length > 0 ? stack[stack.length - 1].taskId : null;

          const [newTask] = await ctx.db
            .insert(tasks)
            .values({
              userId,
              organizationId: ctx.orgId,
              title: t.title,
              description: t.description || null,
              projectId,
              clientId,
              status: t.status,
              priority: t.priority,
              deadline: t.deadline,
              estimatedMinutes: t.estimatedMinutes,
              parentTaskId,
              sourceType: "import",
            })
            .returning({ id: tasks.id });

          if (newTask) {
            stack.push({ indent: t.indent, taskId: newTask.id });
            if (parentTaskId) {
              subtasksCreated++;
            } else {
              tasksCreated++;
            }
          }
        } catch (error) {
          console.error("Todoist task import error:", error);
          tasksSkipped++;
        }
      }

      return {
        projects: projectsCreated,
        tasks: tasksCreated,
        subtasks: subtasksCreated,
        tasksSkipped,
      };
    }),

  // ========== Batch Operations ==========

  // Batch sync invoice status from accounting systems
  batchSyncInvoiceStatus: moduleWriteNoSubProcedure("invoices").mutation(
    async ({ ctx }) => {
      const userId = ctx.session.user.id;

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
      });

      if (!user) {
        throw notFound(await tr("serverErrors", "common.userNotFound"));
      }

      // Get all outstanding invoices with external IDs. Exported drafts are
      // included: they become sent when they are booked there.
      const candidates = await ctx.db.query.invoices.findMany({
        where: and(
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
          inArray(invoices.status, ["draft", "sent", "overdue"]),
          or(
            isNotNull(invoices.billyInvoiceId),
            isNotNull(invoices.dineroInvoiceGuid),
            isNotNull(invoices.economicInvoiceNumber),
            isNotNull(invoices.economicDraftInvoiceNumber),
          ),
          await accessibleClientsFilter(
            ctx.db,
            userId,
            ctx.orgId,
            invoices.clientId,
          ),
        ),
        with: {
          client: {
            columns: {
              name: true,
              economicCustomerNumber: true,
              dineroId: true,
              updatedAt: true,
            },
          },
        },
      });

      const followed = await loadFollowedExports(
        ctx.db,
        candidates.filter((inv) => inv.status === "draft"),
      );
      const outstandingFor = (provider: AccountingProviderId) =>
        candidates.filter(
          (inv) =>
            isExportedTo(provider, inv) &&
            (inv.status !== "draft" || isFollowed(followed, provider, inv)),
        );
      const billyInvoices = outstandingFor("billy");
      // A draft exported before the mark existed (0.43.0) does not follow
      // Dinero, but is asked about too, last, in case it is deleted there.
      const unfollowedDineroDrafts = new Set(
        candidates.filter(
          (inv) =>
            inv.kind === "invoice" &&
            inv.status === "draft" &&
            isExportedTo("dinero", inv) &&
            !isFollowed(followed, "dinero", inv),
        ),
      );
      const dineroInvoices = [
        ...outstandingFor("dinero"),
        ...unfollowedDineroDrafts,
      ];
      const economicInvoices = outstandingFor("economic");

      let synced = 0;
      let updated = 0;
      const errors: string[] = [];
      // String(error) would put the class name in front of the message.
      const errorText = (error: unknown) =>
        error instanceof Error ? error.message : String(error);
      const syncError = async (
        provider: string,
        { kind, invoiceNumber, client }: (typeof candidates)[number],
        error: unknown,
      ) => {
        const label =
          kind === "credit_note"
            ? await tr("serverErrors", "integrations.creditNoteNumbered", {
                number: invoiceNumber,
              })
            : await invoiceLabel({ invoiceNumber, clientName: client.name });
        return `${provider}, ${label}: ${errorText(error)}`;
      };
      /** Every further call would be answered 429 too, so it is said once. */
      const quotaUsed = (provider: string) =>
        tr("serverErrors", "integrations.syncQuotaUsed", { provider });

      // Sync Billy invoices
      if (user.billyApiKey && billyInvoices.length > 0) {
        try {
          const billyApiKey = getApiKey(user.billyApiKey);
          if (!billyApiKey)
            throw new Error(
              await tr("serverErrors", "integrations.billy.decryptFailed"),
            );
          const billy = new BillyIntegration(billyApiKey);

          for (const invoice of billyInvoices) {
            const billyInvoiceId = invoice.billyInvoiceId;
            if (!billyInvoiceId) continue;
            try {
              const status = await billy.getInvoiceStatus(
                billyInvoiceId,
                invoice,
              );
              synced++;
              const changed = await applyProviderStatus(
                ctx.db,
                { provider: "billy", externalId: billyInvoiceId },
                invoice,
                status,
                "leave",
              );
              if (changed) updated++;
            } catch (error) {
              if (isRateLimited(error)) {
                errors.push(await quotaUsed("Billy"));
                break;
              }
              errors.push(await syncError("Billy", invoice, error));
            }
          }
        } catch (error) {
          errors.push(`Billy: ${errorText(error)}`);
        }
      }

      // Sync Dinero invoices
      if (
        (user.dineroRefreshToken ||
          (user.dineroApiKey && user.dineroOrganizationId)) &&
        dineroInvoices.length > 0
      ) {
        try {
          const dinero = await getDineroClient(ctx.db, userId);
          let dineroAccount: Promise<string | undefined> | undefined;
          const dineroAccountId = () => {
            dineroAccount ??= dinero.getConnectedOrganizationId();
            return dineroAccount;
          };

          for (const invoice of dineroInvoices) {
            const dineroInvoiceGuid = invoice.dineroInvoiceGuid;
            if (!dineroInvoiceGuid) continue;
            try {
              const isCreditNote = invoice.kind === "credit_note";
              const status = await dinero.getInvoiceStatus(
                dineroInvoiceGuid,
                isCreditNote ? "creditNote" : "invoice",
                invoice,
              );
              if (
                unfollowedDineroDrafts.has(invoice) &&
                !status.isDeletedDraft
              ) {
                continue;
              }
              synced++;
              if (status.isDeletedDraft) {
                if (
                  !(await releaseDeletedDineroDraft(
                    ctx.db,
                    dinero,
                    invoice,
                    invoice.client,
                    dineroAccountId,
                  ))
                ) {
                  throw new Error(await deletedDraftKept(invoice));
                }
                updated++;
                continue;
              }
              // A credit note never follows Dinero's status.
              if (isCreditNote) continue;
              const changed = await applyProviderStatus(
                ctx.db,
                { provider: "dinero", externalId: dineroInvoiceGuid },
                invoice,
                status,
                "leave",
              );
              if (changed) updated++;
            } catch (error) {
              if (isRateLimited(error)) {
                errors.push(await quotaUsed("Dinero"));
                break;
              }
              errors.push(await syncError("Dinero", invoice, error));
            }
          }
        } catch (error) {
          errors.push(`Dinero: ${errorText(error)}`);
        }
      }

      // Sync e-conomic invoices
      if (
        user.economicAppSecretToken &&
        user.economicAgreementGrantToken &&
        economicInvoices.length > 0
      ) {
        try {
          const appSecret = getApiKey(user.economicAppSecretToken);
          const agreementGrant = getApiKey(user.economicAgreementGrantToken);
          if (!appSecret || !agreementGrant)
            throw new Error(
              await tr("serverErrors", "integrations.economic.noTokens"),
            );
          const economic = new EconomicIntegration(appSecret, agreementGrant);

          for (const invoice of economicInvoices) {
            try {
              const result = await syncEconomicInvoice(
                ctx.db,
                economic,
                invoice,
                "leave",
              );
              synced++;
              if (result.updated) updated++;
            } catch (error) {
              if (isRateLimited(error)) {
                errors.push(await quotaUsed("e-conomic"));
                break;
              }
              errors.push(await syncError("e-conomic", invoice, error));
            }
          }
        } catch (error) {
          errors.push(`e-conomic: ${errorText(error)}`);
        }
      }

      // Log the sync
      await logSync(
        ctx.db,
        userId,
        "batch",
        "sync_invoice_status",
        errors.length > 0 ? "partial" : "success",
        synced,
        errors.length,
        errors.length > 0 ? errors.join("; ") : undefined,
        { updated },
      );

      return {
        checked: synced,
        updated,
        errors,
      };
    },
  ),

  // Get user's default accounting integration preference
  getDefaultIntegration: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        defaultAccountingIntegration: true,
        autoSyncInvoices: true,
        billyApiKey: true,
        dineroApiKey: true,
        dineroRefreshToken: true,
        economicAppSecretToken: true,
      },
    });

    if (!user) {
      throw notFound(await tr("serverErrors", "common.userNotFound"));
    }

    // Determine available integrations
    const available: string[] = [];
    if (user.billyApiKey) available.push("billy");
    if (user.dineroRefreshToken || user.dineroApiKey) available.push("dinero");
    if (user.economicAppSecretToken) available.push("economic");

    return {
      defaultIntegration: user.defaultAccountingIntegration || null,
      autoSync: user.autoSyncInvoices || false,
      availableIntegrations: available,
    };
  }),

  // Update user's default accounting integration preference
  setDefaultIntegration: orgAdminProcedure
    .input(
      z.object({
        integration: z
          .enum(["billy", "dinero", "economic"])
          .nullable()
          .optional(),
        autoSync: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const updateData: Record<string, unknown> = {
        updatedAt: new Date(),
      };

      if (input.integration !== undefined) {
        updateData.defaultAccountingIntegration = input.integration;
      }

      if (input.autoSync !== undefined) {
        updateData.autoSyncInvoices = input.autoSync;
      }

      await ctx.db.update(users).set(updateData).where(eq(users.id, userId));

      return { success: true };
    }),

  // Batch mark invoices as overdue
  batchMarkOverdue: moduleWriteNoSubProcedure("invoices").mutation(
    async ({ ctx }) => {
      const overdue = await ctx.db
        .update(invoices)
        .set({ status: "overdue", updatedAt: new Date() })
        .where(
          and(
            ctx.orgId
              ? eq(invoices.organizationId, ctx.orgId)
              : eq(invoices.userId, ctx.session.user.id),
            eq(invoices.status, "sent"),
            await accessibleClientsFilter(
              ctx.db,
              ctx.session.user.id,
              ctx.orgId,
              invoices.clientId,
            ),
            // Not overdue until the day after the due date
            lt(invoices.dueDate, entryDateFromStr(copenhagenToday())),
          ),
        )
        .returning({ id: invoices.id });

      return { markedOverdue: overdue.length };
    },
  ),

  // ===== DINERO OAUTH 2.0 =====
  // Connect flow is initiated via GET /api/integrations/dinero/start
  // (server-side cookies + redirect). No tRPC procedure is needed to
  // build the authorization URL anymore.

  // Disconnect Dinero OAuth. Also revokes the refresh token at Visma so
  // the "TimeTrack is connected" session on Visma's side is cleared, not
  // just our local DB row. Each user owns their own connection.
  dineroDisconnect: orgAdminProcedure.mutation(async ({ ctx }) => {
    // @ts-expect-error - db type mismatch between drizzle versions
    await disconnectDinero(ctx.db, ctx.session.user.id);
    return { success: true };
  }),

  // Get pending Dinero orgs (user has multiple pro orgs, needs to choose)
  getPendingDineroOrgs: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const rows = await ctx.db
      .select()
      .from(dineroOAuthPending)
      .where(
        and(
          eq(dineroOAuthPending.userId, userId),
          gt(dineroOAuthPending.expiresAt, new Date()),
        ),
      )
      .limit(1);

    const pending = rows[0];
    if (!pending) return null;

    return {
      organizations: pending.organizations as Array<{
        id: number;
        name: string;
        isPro: boolean;
      }>,
      expiresAt: pending.expiresAt,
    };
  }),

  // Complete Dinero connection with user-selected org
  completeDineroConnection: orgAdminProcedure
    .input(z.object({ organizationId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const rows = await ctx.db
        .select()
        .from(dineroOAuthPending)
        .where(
          and(
            eq(dineroOAuthPending.userId, userId),
            gt(dineroOAuthPending.expiresAt, new Date()),
          ),
        )
        .limit(1);

      const pending = rows[0];
      if (!pending) {
        throw badRequest(
          await tr("serverErrors", "integrations.dinero.noPending"),
        );
      }

      const orgs = pending.organizations as Array<{
        id: number;
        name: string;
        isPro: boolean;
      }>;
      const selectedOrg = orgs.find((o) => o.id === input.organizationId);
      if (!selectedOrg) {
        throw badRequest(
          await tr("serverErrors", "integrations.dinero.invalidOrg"),
        );
      }

      const accessToken = decrypt(pending.encryptedAccessToken);
      const refreshToken = decrypt(pending.encryptedRefreshToken);
      if (!accessToken || !refreshToken) {
        throw new Error(
          await tr("serverErrors", "integrations.dinero.tokensDecryptFailed"),
        );
      }

      const tokens = {
        accessToken,
        refreshToken,
        expiresIn: Math.max(
          0,
          Math.floor((pending.tokenExpiry.getTime() - Date.now()) / 1000),
        ),
      };

      // @ts-expect-error - db type mismatch between drizzle versions
      await saveDineroConnection(ctx.db, userId, tokens, {
        id: selectedOrg.id,
        name: selectedOrg.name,
      });

      await ctx.db
        .delete(dineroOAuthPending)
        .where(eq(dineroOAuthPending.userId, userId));

      return { success: true, orgName: selectedOrg.name };
    }),

  // Get Dinero products from product catalog
  getDineroProducts: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const dinero = await getDineroClient(ctx.db, userId);
    return withIntegrationErrorHandling(async () => {
      return dinero.getProducts();
    });
  }),

  // Get Dinero product mapping (timer vs. klippekort)
  getDineroProductMapping: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        dineroProductGuidTime: true,
        dineroProductGuidKlippekort: true,
      },
    });

    return {
      productGuidTime: user?.dineroProductGuidTime ?? null,
      productGuidKlippekort: user?.dineroProductGuidKlippekort ?? null,
    };
  }),

  // Set Dinero product mapping
  setDineroProductMapping: orgAdminProcedure
    .input(
      z.object({
        productGuidTime: z.string().nullable().optional(),
        productGuidKlippekort: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (input.productGuidTime !== undefined) {
        updates.dineroProductGuidTime = input.productGuidTime;
      }
      if (input.productGuidKlippekort !== undefined) {
        updates.dineroProductGuidKlippekort = input.productGuidKlippekort;
      }

      await ctx.db.update(users).set(updates).where(eq(users.id, userId));

      return { success: true };
    }),

  // ===== E-CONOMIC APP ACCESS GRANT =====

  // Connect flow now initiated via GET /api/integrations/economic/start
  // (server-side CSRF cookie + redirect). See Dinero for the same pattern.

  economicDisconnect: orgAdminProcedure.mutation(async ({ ctx }) => {
    // @ts-expect-error - db type mismatch between drizzle versions
    await disconnectEconomic(ctx.db, ctx.session.user.id);
    return { success: true };
  }),
});
