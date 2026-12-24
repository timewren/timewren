import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";
import { getUserOrgId } from "@/lib/cron/get-user-org";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { integrationSyncLogs, invoices, users } from "@/lib/db/schema";
import { IntegrationAuthError, isRateLimited } from "@/lib/integrations/base";
import { BillyIntegration } from "@/lib/integrations/billy";
import {
  type AmbiguousMatch,
  matchUnlinkedInvoices,
  toIsoDate,
} from "@/lib/integrations/billy-match";
import {
  type AccountingProvider,
  recordConnectionState,
} from "@/lib/integrations/connection-state";
import { DineroIntegration } from "@/lib/integrations/dinero";
import { getValidDineroToken } from "@/lib/integrations/dinero-oauth";
import { EconomicIntegration } from "@/lib/integrations/economic";
import { findBookedEconomicInvoice } from "@/lib/invoices/economic-status";
import {
  followBookedInvoice,
  isFollowed,
  loadFollowedExports,
} from "@/lib/invoices/follow-export";
import { markInvoicePaid } from "@/lib/invoices/mark-paid";
import type { ReadInvoice } from "@/lib/invoices/provider-check";
import {
  contactResolves,
  isProviderNotFound,
  releaseMissingProviderLink,
} from "@/lib/invoices/provider-export-state";
import {
  type ProviderLink,
  saveEconomicBookedNumber,
} from "@/lib/invoices/provider-link";
import { decrypt } from "@/lib/utils/encryption";
import { captureRouteError, cronErrorText } from "@/lib/utils/sentry";

/**
 * Invoice Sync Cron Job
 *
 * Syncs invoice payment status from Billy/Dinero back to TimeTrack
 * Runs every 15 minutes for users with autoSyncInvoices enabled
 *
 * Add to vercel.json:
 * {
 *   "crons": [{
 *     "path": "/api/cron/invoice-sync",
 *     "schedule": "0,15,30,45 * * * *"
 *   }]
 * }
 */

/** Hvor langt tilbage ukoblede fakturaer forsøges koblet til Billy */
const BILLY_AUTO_LINK_DAYS = 60;

/**
 * Kobler sendte/forfaldne fakturaer uden Billy-id til den tilsvarende
 * godkendte Billy-faktura (fakturadato + nettobeløb, ét entydigt hit).
 * Fakturaer oprettet direkte i Billy (fx fra Mahope HQ) kunne ellers aldrig
 * blive markeret betalt (#584, #730). Kører før betalingstjekket, så en
 * nykoblet faktura får sin status i samme kørsel.
 */
async function autoLinkBillyInvoices(
  billy: BillyIntegration,
  scope: SQL,
): Promise<number> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCDate(since.getUTCDate() - BILLY_AUTO_LINK_DAYS);

  const unlinked = await db.query.invoices.findMany({
    where: and(
      scope,
      inArray(invoices.status, ["sent", "overdue"]),
      eq(invoices.kind, "invoice"),
      isNull(invoices.billyInvoiceId),
      gte(invoices.issueDate, since),
    ),
    columns: { id: true, invoiceNumber: true, issueDate: true, amount: true },
    with: { client: { columns: { billyId: true } } },
  });
  if (unlinked.length === 0) return 0;

  const billyInvoices = await billy.getInvoices({
    minEntryDate: toIsoDate(since),
  });
  const billyIds = billyInvoices.flatMap((b) => (b.id ? [b.id] : []));
  if (billyIds.length === 0) return 0;

  // En Billy-faktura der allerede er koblet i org'en må ikke genbruges.
  const alreadyLinked = await db.query.invoices.findMany({
    where: and(scope, inArray(invoices.billyInvoiceId, billyIds)),
    columns: { billyInvoiceId: true },
  });
  const taken = new Set(alreadyLinked.map((r) => r.billyInvoiceId));

  const ambiguous: AmbiguousMatch[] = [];
  const matches = matchUnlinkedInvoices(
    unlinked.map((inv) => ({ ...inv, billyContactId: inv.client?.billyId })),
    billyInvoices.filter((b) => !taken.has(b.id ?? null)),
    ambiguous,
  );

  let linked = 0;
  for (const m of matches) {
    // isNull-vagten gør koblingen idempotent ved samtidige kørsler.
    const updated = await db
      .update(invoices)
      .set({ billyInvoiceId: m.billyId, updatedAt: new Date() })
      .where(
        and(scope, eq(invoices.id, m.localId), isNull(invoices.billyInvoiceId)),
      )
      .returning({ id: invoices.id });
    if (updated.length === 0) continue;
    linked++;
    console.warn(
      `[Invoice Sync] Billy: Linked ${m.invoiceNumber} to Billy #${m.billyInvoiceNo ?? m.billyId}`,
    );
  }
  for (const a of ambiguous) {
    console.warn(
      `[Invoice Sync] Billy: ${a.invoiceNumber} not linked — ambiguous candidates ${a.billyIds.join(", ")}; link manually`,
    );
  }
  return linked;
}

/**
 * A 404 in the provider's own words (base.ts) only clears the link when the
 * connection is provably the account the invoice was exported to (see
 * canReleaseMissingProviderLink): a different connected account also answers
 * 404 for a valid link. Errors while deciding keep the link.
 */
async function releaseIfMissing(
  opts: Parameters<typeof releaseMissingProviderLink>[0],
) {
  try {
    return await releaseMissingProviderLink(opts);
  } catch (error) {
    console.error(
      `[Invoice Sync] ${opts.provider}: Could not check the account of invoice ${opts.invoice.id}:`,
      error,
    );
    return false;
  }
}

export const GET = withCronLogging("invoice-sync", async (_request) => {
  // Find all users with auto-sync enabled and at least one integration configured
  const usersWithSync = await db.query.users.findMany({
    where: and(
      eq(users.autoSyncInvoices, true),
      or(
        isNotNull(users.billyApiKey),
        isNotNull(users.dineroApiKey),
        isNotNull(users.dineroRefreshToken),
        isNotNull(users.economicAppSecretToken),
      ),
    ),
  });

  console.warn(
    `[Invoice Sync] Found ${usersWithSync.length} users with auto-sync enabled`,
  );

  let totalSynced = 0;
  let totalUpdated = 0;

  for (const user of usersWithSync) {
    // Én gang pr. udbyder og kørsel er nok.
    const checked = new Set<AccountingProvider>();
    const loginWorks = async (provider: AccountingProvider) => {
      if (checked.has(provider)) return;
      checked.add(provider);
      await recordConnectionState(db, user.id, provider, true);
    };
    try {
      // Org-scoped cron: invoices are shared org data, use orgId when available
      const orgId = await getUserOrgId(user.id);
      const scope = orgId
        ? eq(invoices.organizationId, orgId)
        : eq(invoices.userId, user.id);

      if (user.billyApiKey) {
        try {
          await autoLinkBillyInvoices(
            new BillyIntegration(decrypt(user.billyApiKey)),
            scope,
          );
        } catch (error) {
          console.error(
            `[Invoice Sync] Billy: Error linking unlinked invoices for user ${user.id}:`,
            error,
          );
        }
      }

      // Invoices with an external ID: sent/overdue ones are checked for
      // payment. A draft becomes sent when it is booked there and its export
      // is marked for it (follow-export.ts); a Billy/Dinero draft that no
      // longer exists has its link released, so it can be exported again.
      const outstandingInvoices = await db.query.invoices.findMany({
        where: and(
          scope,
          inArray(invoices.status, ["draft", "sent", "overdue"]),
          or(
            isNotNull(invoices.billyInvoiceId),
            isNotNull(invoices.dineroInvoiceGuid),
            isNotNull(invoices.economicInvoiceNumber),
            isNotNull(invoices.economicDraftInvoiceNumber),
          ),
        ),
        with: {
          client: {
            columns: {
              billyId: true,
              dineroId: true,
              economicCustomerNumber: true,
              updatedAt: true,
            },
          },
        },
      });

      if (outstandingInvoices.length === 0) continue;

      const drafts = outstandingInvoices.filter(
        (inv) => inv.status === "draft",
      );
      const followed = await loadFollowedExports(db, drafts);
      /** The status here after a draft has followed the provider's. */
      const followStatus = async (
        link: ProviderLink,
        invoice: (typeof outstandingInvoices)[number],
        there: ReadInvoice & { isBooked: boolean },
      ) => {
        if (
          invoice.status !== "draft" ||
          !there.isBooked ||
          !isFollowed(followed, link.provider, invoice) ||
          !(await followBookedInvoice(db, link, invoice.id, there)).sent
        ) {
          return invoice.status;
        }
        console.warn(
          `[Invoice Sync] ${link.provider}: Invoice ${invoice.id} is booked, marked as sent`,
        );
        totalUpdated++;
        return "sent";
      };

      console.warn(
        `[Invoice Sync] User ${user.id}: Checking ${outstandingInvoices.length} outstanding invoices`,
      );

      // Sync Billy invoices
      if (user.billyApiKey) {
        const billyInvoices = outstandingInvoices.filter(
          (inv) => inv.billyInvoiceId,
        );

        if (billyInvoices.length > 0) {
          try {
            const billy = new BillyIntegration(decrypt(user.billyApiKey));
            let billyAccount: Promise<string | undefined> | undefined;
            const billyAccountId = () => {
              billyAccount ??= billy.getOrganization().then((org) => org.id);
              return billyAccount;
            };
            let billyIds: Promise<Set<string>> | undefined;
            const isInBilly = async (id: string) => {
              billyIds ??= billy.getAllInvoiceIds();
              return (await billyIds).has(id);
            };

            for (const invoice of billyInvoices) {
              const billyInvoiceId = invoice.billyInvoiceId;
              if (!billyInvoiceId) continue;
              const link = {
                provider: "billy",
                externalId: billyInvoiceId,
              } as const;
              try {
                const status = await billy.getInvoiceStatus(
                  billyInvoiceId,
                  invoice,
                );
                await loginWorks("billy");
                totalSynced++;

                const current = await followStatus(link, invoice, status);
                if (status.isPaid && current !== "draft") {
                  // null: en samtidig webhook/bruger har allerede ændret den
                  const paid = await markInvoicePaid(db, {
                    invoiceId: invoice.id,
                    link,
                    paidDate: new Date(),
                    previousStatus: current,
                  });

                  if (paid) {
                    console.warn(
                      `[Invoice Sync] Billy: Invoice ${invoice.invoiceNumber} marked as paid`,
                    );
                    totalUpdated++;
                  }
                }
              } catch (error) {
                const released =
                  isProviderNotFound(error) &&
                  (await releaseIfMissing({
                    database: db,
                    provider: "billy",
                    invoice,
                    client: invoice.client,
                    externalId: billyInvoiceId,
                    currentAccountId: billyAccountId,
                    clientContactExists: () =>
                      contactResolves(invoice.client?.billyId, (id) =>
                        billy.getContact(id),
                      ),
                    isStillListed: () => isInBilly(billyInvoiceId),
                  }));
                if (released) {
                  console.warn(
                    `[Invoice Sync] Billy: Invoice ${invoice.invoiceNumber} no longer exists in Billy — cleared billyInvoiceId`,
                  );
                } else {
                  console.error(
                    `[Invoice Sync] Billy: Error checking invoice ${invoice.invoiceNumber}:`,
                    error,
                  );
                  if (error instanceof IntegrationAuthError) {
                    await recordConnectionState(
                      db,
                      user.id,
                      "billy",
                      false,
                      error.message,
                    );
                    break;
                  }
                  // Kontoens kvote er brugt: resten tages i næste kørsel.
                  if (isRateLimited(error)) break;
                }
              }
            }
          } catch (error) {
            console.error(
              `[Invoice Sync] Billy: Error initializing for user ${user.id}:`,
              error,
            );
          }
        }
      }

      // Sync Dinero invoices
      const dineroOrganizationId = user.dineroOrganizationId;
      const hasDinero =
        (user.dineroRefreshToken || user.dineroApiKey) && dineroOrganizationId;
      if (hasDinero) {
        const dineroInvoices = outstandingInvoices.filter(
          (inv) => inv.dineroInvoiceGuid,
        );

        if (dineroInvoices.length > 0) {
          try {
            let dineroApiKey: string;
            if (user.dineroRefreshToken) {
              // OAuth user — get valid (possibly refreshed) access token
              // @ts-expect-error - db type mismatch between drizzle versions
              const token = await getValidDineroToken(db, user.id);
              // Fanges nedenfor: kun Dinero springes over, ikke e-conomic.
              if (!token) throw new Error("Dinero must be connected again");
              dineroApiKey = token.accessToken;
            } else if (user.dineroApiKey) {
              // Legacy API key — decrypt before use
              dineroApiKey = decrypt(user.dineroApiKey);
            } else {
              throw new Error("Dinero is not connected");
            }
            const dinero = new DineroIntegration(
              dineroApiKey,
              dineroOrganizationId,
            );
            let dineroAccount: Promise<string | undefined> | undefined;
            const dineroAccountId = () => {
              dineroAccount ??= dinero.getConnectedOrganizationId();
              return dineroAccount;
            };

            for (const invoice of dineroInvoices) {
              const dineroInvoiceGuid = invoice.dineroInvoiceGuid;
              if (!dineroInvoiceGuid) continue;
              const link = {
                provider: "dinero",
                externalId: dineroInvoiceGuid,
              } as const;
              try {
                const status = await dinero.getInvoiceStatus(
                  dineroInvoiceGuid,
                  "invoice",
                  invoice,
                );
                await loginWorks("dinero");
                totalSynced++;

                const current = await followStatus(link, invoice, status);
                if (status.isPaid && current !== "draft") {
                  // null: en samtidig webhook/bruger har allerede ændret den
                  const paid = await markInvoicePaid(db, {
                    invoiceId: invoice.id,
                    link,
                    paidDate: new Date(),
                    previousStatus: current,
                  });

                  if (paid) {
                    console.warn(
                      `[Invoice Sync] Dinero: Invoice ${invoice.invoiceNumber} marked as paid`,
                    );
                    totalUpdated++;
                  }
                }
              } catch (error) {
                const released =
                  isProviderNotFound(error) &&
                  (await releaseIfMissing({
                    database: db,
                    provider: "dinero",
                    invoice,
                    client: invoice.client,
                    externalId: dineroInvoiceGuid,
                    currentAccountId: dineroAccountId,
                    clientContactExists: () =>
                      contactResolves(invoice.client?.dineroId, (id) =>
                        dinero.getContact(id),
                      ),
                  }));
                if (released) {
                  console.warn(
                    `[Invoice Sync] Dinero: Invoice ${invoice.invoiceNumber} no longer exists in Dinero — cleared dineroInvoiceGuid`,
                  );
                } else {
                  console.error(
                    `[Invoice Sync] Dinero: Error checking invoice ${invoice.invoiceNumber}:`,
                    error,
                  );
                  if (error instanceof IntegrationAuthError) {
                    await recordConnectionState(
                      db,
                      user.id,
                      "dinero",
                      false,
                      error.message,
                    );
                    break;
                  }
                  // Kontoens kvote er brugt: resten tages i næste kørsel.
                  if (isRateLimited(error)) break;
                }
              }
            }
          } catch (error) {
            console.error(
              `[Invoice Sync] Dinero: Error initializing for user ${user.id}:`,
              error,
            );
          }
        }
      }

      // Sync e-conomic invoices
      const economicAppSecretToken = user.economicAppSecretToken;
      const economicAgreementGrantToken = user.economicAgreementGrantToken;
      const hasEconomic = economicAppSecretToken && economicAgreementGrantToken;
      if (hasEconomic) {
        // A draft's link is never released here, so only marked ones are read.
        const economicInvoices = outstandingInvoices.filter(
          (inv) =>
            (inv.economicInvoiceNumber || inv.economicDraftInvoiceNumber) &&
            (inv.status !== "draft" || isFollowed(followed, "economic", inv)),
        );

        if (economicInvoices.length > 0) {
          try {
            const appSecret = decrypt(economicAppSecretToken);
            const agreementGrant = decrypt(economicAgreementGrantToken);
            const economic = new EconomicIntegration(appSecret, agreementGrant);

            for (const invoice of economicInvoices) {
              try {
                const booked = await findBookedEconomicInvoice(
                  economic,
                  invoice,
                  invoice.client?.economicCustomerNumber,
                );
                await loginWorks("economic");
                totalSynced++;
                // Still a draft in e-conomic, or not certainly ours: the
                // link stays, so the invoice cannot be exported twice.
                if (!booked) continue;
                const link = await saveEconomicBookedNumber(
                  db,
                  invoice,
                  booked.bookedInvoiceNumber,
                );
                // The invoice got another link while e-conomic answered.
                if (!link) continue;

                const current = await followStatus(link, invoice, {
                  ...booked,
                  isBooked: true,
                });
                if (booked.isPaid && current !== "draft") {
                  // null: en samtidig webhook/bruger har allerede ændret den
                  const paid = await markInvoicePaid(db, {
                    invoiceId: invoice.id,
                    link,
                    paidDate: new Date(),
                    previousStatus: current,
                  });

                  if (paid) {
                    console.warn(
                      `[Invoice Sync] e-conomic: Invoice ${invoice.invoiceNumber} marked as paid`,
                    );
                    totalUpdated++;
                  }
                }
              } catch (error) {
                console.error(
                  `[Invoice Sync] e-conomic: Error checking invoice ${invoice.invoiceNumber}:`,
                  error,
                );
                if (error instanceof IntegrationAuthError) {
                  await recordConnectionState(
                    db,
                    user.id,
                    "economic",
                    false,
                    error.message,
                  );
                  break;
                }
                // Kontoens kvote er brugt: resten tages i næste kørsel.
                if (isRateLimited(error)) break;
              }
            }
          } catch (error) {
            console.error(
              `[Invoice Sync] e-conomic: Error initializing for user ${user.id}:`,
              error,
            );
          }
        }
      }
    } catch (error) {
      captureRouteError(error, {
        route: "/api/cron/invoice-sync",
        type: "cron",
      });
      // Bruger-id'et som kontekst, ikke i beskeden; teksten uden query-værdier.
      console.error(
        "[Invoice Sync] Error processing user:",
        cronErrorText(error),
        {
          userId: user.id,
        },
      );
    }
  }

  // Log sync run
  // NOTE: Uses first user's ID for the foreign key — not ideal but avoids
  // adding a nullable userId or system user just for cron logging.
  if (usersWithSync.length > 0) {
    const firstUserOrgId = await getUserOrgId(usersWithSync[0].id);
    await db.insert(integrationSyncLogs).values({
      userId: usersWithSync[0].id,
      organizationId: firstUserOrgId,
      integrationType: "cron",
      operation: "invoice_sync",
      status: "success",
      itemsProcessed: totalUpdated,
      metadata: {
        usersChecked: usersWithSync.length,
        invoicesChecked: totalSynced,
        invoicesUpdated: totalUpdated,
        timestamp: new Date().toISOString(),
      },
    });
  }

  console.warn(
    `[Invoice Sync] Complete: ${totalSynced} invoices checked, ${totalUpdated} updated`,
  );

  return {
    itemsProcessed: totalSynced,
    itemsSucceeded: totalUpdated,
    metadata: {
      usersChecked: usersWithSync.length,
      invoicesChecked: totalSynced,
      invoicesUpdated: totalUpdated,
    },
  };
});
