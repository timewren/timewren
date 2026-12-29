import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { tr } from "@/i18n/server-text";
import type { db as dbType } from "@/lib/db";
import { integrationSyncLogs, invoices } from "@/lib/db/schema";
import { conflict } from "@/lib/trpc/errors";
import {
  invoiceLogScope,
  isDefiniteSendFailure,
  type ProviderLogInvoice,
} from "./provider-export-state";
import { type AccountingProviderId, PROVIDER_NAMES } from "./provider-vat";
import { DraftUncertainError, hadUncertainExport } from "./uncertain-export";

type Database = typeof dbType;

/**
 * An attempt to create a draft, logged as "partial" before the accounting
 * system is called and as "success" when the draft is linked. One left behind
 * is open: the draft may be there. `checkedByUser` marks one that the user has
 * found made no draft.
 */
export const CREATE_OPERATION = "create_invoice_draft";

const attemptInvoiceId = sql<string>`${integrationSyncLogs.metadata}->>'invoiceId'`;

const isOpenAttempt = (
  provider: AccountingProviderId,
  exported: ProviderLogInvoice[],
) =>
  and(
    invoiceLogScope(exported[0]),
    eq(integrationSyncLogs.integrationType, provider),
    eq(integrationSyncLogs.operation, CREATE_OPERATION),
    eq(integrationSyncLogs.status, "partial"),
    inArray(
      attemptInvoiceId,
      exported.map((invoice) => invoice.id),
    ),
  );

/** Empty until the invoice is linked to the accounting system. */
const LINKS = {
  billy: sql`concat(${invoices.billyInvoiceId})`,
  dinero: sql`concat(${invoices.dineroInvoiceGuid})`,
  economic: sql`concat(${invoices.economicInvoiceNumber}, ${invoices.economicDraftInvoiceNumber})`,
};

/**
 * The open attempts of the invoices, latest first. The invoices must share
 * organization, or owner when they have none.
 */
export async function openDraftAttempts(
  db: Pick<Database, "select">,
  provider: AccountingProviderId,
  exported: ProviderLogInvoice[],
) {
  if (exported.length === 0) return [];
  const { metadata, createdAt } = integrationSyncLogs;
  return db
    .select({
      id: integrationSyncLogs.id,
      invoiceId: attemptInvoiceId,
      /** The call may still be on its way, also when its lock was lost. */
      isRunning: sql<boolean>`(${metadata}->'ended' IS NULL AND ${createdAt} > now() - interval '5 minutes')`,
    })
    .from(integrationSyncLogs)
    .where(isOpenAttempt(provider, exported))
    .orderBy(desc(createdAt), desc(integrationSyncLogs.id));
}

/**
 * Logs the attempt, but only while the connection is the one that took the
 * export lock: a new connection does not have the lock, and another export may.
 * An export that lost its lock can also have linked a draft since the invoice
 * was read, or have begun a new attempt. It links before it closes its attempt,
 * so one statement sees at least one of the two.
 */
async function startAttempt(
  db: Pick<Database, "execute">,
  provider: AccountingProviderId,
  invoice: ProviderLogInvoice,
  lockPid: number,
) {
  const metadata = JSON.stringify({ invoiceId: invoice.id });
  const [row] = await db.execute<{ id: string }>(sql`
    INSERT INTO ${integrationSyncLogs}
      (user_id, organization_id, integration_type, operation, status, metadata)
    SELECT ${invoice.userId}::text, ${invoice.organizationId}::text,
      ${provider}::text, ${CREATE_OPERATION}::text, 'partial', ${metadata}::jsonb
    FROM ${invoices}
    WHERE ${invoices.id} = ${invoice.id}
      AND pg_backend_pid() = ${lockPid}::int
      AND ${LINKS[provider]} = ''
      AND NOT EXISTS (
        SELECT 1 FROM ${integrationSyncLogs}
        WHERE ${isOpenAttempt(provider, [invoice])}
      )
    RETURNING id`);
  return row?.id;
}

const closeAttempts = (
  db: Pick<Database, "update">,
  ids: string[],
  checkedByUser = false,
) =>
  db
    .update(integrationSyncLogs)
    .set({
      status: "success",
      ...(checkedByUser && {
        metadata: sql`${integrationSyncLogs.metadata} || '{"checkedByUser":true}'::jsonb`,
      }),
    })
    .where(inArray(integrationSyncLogs.id, ids));

/** What is not saved here leaves the attempt open, which is the safe side. */
const logFailure = (error: unknown) =>
  console.error("[Invoice export] saving failed:", error);

const draftUncertain = async (
  provider: AccountingProviderId,
  cause?: unknown,
) =>
  new DraftUncertainError(
    await tr("serverErrors", "integrations.draftUncertain", {
      provider: PROVIDER_NAMES[provider],
    }),
    cause,
  );

/**
 * Creates the draft in the accounting system and links it, at most once per
 * invoice. After an attempt without a certain result, the earlier draft is
 * looked up. If it is not found, no new one is made (DraftUncertainError)
 * until the user has checked the accounting system.
 */
export async function createDraftOnce<T>(opts: {
  db: Database;
  provider: AccountingProviderId;
  invoice: ProviderLogInvoice;
  /** The connection that took the export lock. */
  lockPid: number;
  /** The latest open attempt, when the user has found that it made no draft. */
  checkedAttemptId?: string;
  /** The draft of an earlier attempt, if it can be recognised. */
  find: () => Promise<T | null>;
  /**
   * Tries the login, where `create` can be the first call. There a refused
   * login may look like a lost answer, and the user is asked for no reason.
   */
  ensureLogin?: () => Promise<void>;
  create: () => Promise<T>;
  /** Saves the draft's id on the invoice; throws when it has none. */
  link: (draft: T) => Promise<unknown>;
}): Promise<{ draft: T; createdNow: boolean }> {
  const { db, provider, invoice } = opts;
  const open = await openDraftAttempts(db, provider, [invoice]);
  const openIds = open.map((attempt) => attempt.id);
  if (open.some((attempt) => attempt.isRunning)) {
    throw conflict(
      await tr("serverErrors", "integrations.draftUnfinished", {
        provider: PROVIDER_NAMES[provider],
      }),
    );
  }

  if (open.length > 0 || (await hadUncertainExport(db, provider, invoice))) {
    const earlier = await opts.find();
    if (earlier) {
      await opts.link(earlier).catch(async (error) => {
        logFailure(error);
        throw await draftUncertain(provider, error);
      });
      if (openIds.length > 0) {
        await closeAttempts(db, openIds).catch(logFailure);
      }
      return { draft: earlier, createdNow: false };
    }
  }

  if (open.length > 0) {
    if (opts.checkedAttemptId !== open[0].id) {
      throw await draftUncertain(provider);
    }
    await closeAttempts(db, openIds, true);
  }

  await opts.ensureLogin?.();
  const attemptId = await startAttempt(db, provider, invoice, opts.lockPid);
  if (!attemptId) {
    const [row] = await db
      .select({ isLinked: sql<boolean>`${LINKS[provider]} <> ''` })
      .from(invoices)
      .where(eq(invoices.id, invoice.id));
    throw conflict(
      await tr(
        "serverErrors",
        row?.isLinked
          ? `integrations.${provider}.invoiceAlreadyExported`
          : "invoices.exportInProgress",
      ),
    );
  }
  const thisAttempt = eq(integrationSyncLogs.id, attemptId);
  const uncertain = async (error: unknown) => {
    await db
      .update(integrationSyncLogs)
      .set({
        metadata: sql`${integrationSyncLogs.metadata} || '{"ended":true}'::jsonb`,
      })
      .where(thisAttempt)
      .catch(logFailure);
    return draftUncertain(provider, error);
  };

  let draft: T;
  try {
    draft = await opts.create();
  } catch (error) {
    if (!isDefiniteSendFailure(error)) throw await uncertain(error);
    await db.delete(integrationSyncLogs).where(thisAttempt).catch(logFailure);
    throw error;
  }
  try {
    await opts.link(draft);
  } catch (error) {
    logFailure(error);
    throw await uncertain(error);
  }
  await closeAttempts(db, [attemptId]).catch(logFailure);
  return { draft, createdNow: true };
}
