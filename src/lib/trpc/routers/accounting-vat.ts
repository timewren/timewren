/**
 * VAT in the accounting exports: the user's choice of where each kind of
 * sale is booked, and what an export dialog must ask before it can export.
 */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { tr } from "@/i18n/server-text";
import type { db as dbType } from "@/lib/db";
import {
  companyProfiles,
  invoices,
  invoiceTemplates,
  users,
} from "@/lib/db/schema";
import { parseVatTreatment } from "@/lib/einvoice/model";
import { BillyIntegration } from "@/lib/integrations/billy";
import { EconomicIntegration } from "@/lib/integrations/economic";
import { openDraftAttempts } from "@/lib/invoices/create-draft";
import { isExportedTo, knownSupplyType } from "@/lib/invoices/provider-export";
import {
  ACCOUNTING_PROVIDERS,
  type AccountingProviderId,
  chooseVatOption,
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
  isVatCase,
  resolveVatCase,
  type VatCase,
  vatCaseRate,
  ZERO_VAT_CASES,
} from "@/lib/invoices/vat-case";
import { badRequest } from "../errors";
import {
  moduleReadProcedure,
  protectedProcedure,
  router,
  subscribedOrgAdminProcedure,
} from "../trpc";
import { accessibleClientsFilter } from "./clientAccess";
import { getApiKey, getDineroClient } from "./integrations";

const providerInput = z.enum(ACCOUNTING_PROVIDERS);
const vatCaseInput = z.custom<VatCase>(
  (value) => typeof value === "string" && isVatCase(value),
);

/** A contact that Billy would put in each situation. */
function sampleContact(vatCase: VatCase) {
  const countryId = vatCase.startsWith("eu_")
    ? "DE"
    : vatCase.startsWith("export_")
      ? "US"
      : "DK";
  return { countryId, type: "company" as const };
}

/** The places in the user's books per situation, and the default one. */
async function loadOptions(
  db: typeof dbType,
  user: typeof users.$inferSelect,
  provider: AccountingProviderId,
  productNumber: string | undefined,
): Promise<{
  optionsFor: (vatCase: VatCase) => VatOption[];
  defaultId: string | null;
}> {
  const notConnected = async () =>
    badRequest(
      await tr("serverErrors", "integrations.vat.notConnected", {
        provider: PROVIDER_NAMES[provider],
      }),
    );
  if (provider === "billy") {
    const apiKey = getApiKey(user.billyApiKey);
    if (!apiKey) throw await notConnected();
    const optionsFor = await billyVatOptions(new BillyIntegration(apiKey));
    return {
      optionsFor: (vatCase) => optionsFor(sampleContact(vatCase)),
      defaultId: user.billyDefaultProductId,
    };
  }
  if (provider === "dinero") {
    const options = await dineroVatOptions(await getDineroClient(db, user.id));
    return {
      optionsFor: () => options,
      defaultId: user.dineroDefaultAccountNumber?.toString() ?? null,
    };
  }
  const secret = getApiKey(user.economicAppSecretToken);
  const grant = getApiKey(user.economicAgreementGrantToken);
  if (!secret || !grant) throw await notConnected();
  const product = productNumber ?? user.economicDefaultProductNumber;
  const options = product
    ? await economicVatOptions(new EconomicIntegration(secret, grant), product)
    : [];
  return {
    optionsFor: () => options,
    // Zone 1 is the zone TimeTrack gives new customers.
    defaultId: product ? economicVatId(product, 1) : null,
  };
}

async function loadUser(db: Pick<typeof dbType, "query">, userId: string) {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw badRequest(await tr("serverErrors", "common.unknownError"));
  return user;
}

export const accountingVatRouter = router({
  /**
   * Every situation the business can meet, with the places that have the
   * right rate, the one in use, and whether the user chose it.
   */
  settings: protectedProcedure
    .input(
      z.object({
        provider: providerInput,
        /** e-conomic: the product whose VAT zones are offered. */
        productNumber: z.string().min(1).max(255).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const user = await loadUser(ctx.db, userId);
      const [{ optionsFor, defaultId }, profile, templates, issued] =
        await Promise.all([
          loadOptions(ctx.db, user, input.provider, input.productNumber),
          ctx.db.query.companyProfiles.findFirst({
            where: ctx.orgId
              ? eq(companyProfiles.organizationId, ctx.orgId)
              : eq(companyProfiles.userId, userId),
            columns: { vatRegistered: true },
          }),
          ctx.db.query.invoiceTemplates.findMany({
            where: ctx.orgId
              ? eq(invoiceTemplates.organizationId, ctx.orgId)
              : eq(invoiceTemplates.userId, userId),
            columns: { vatRate: true },
          }),
          // What is already issued keeps its rate when the settings change.
          ctx.db
            .selectDistinct({
              rate: invoices.issuedVatRate,
              registered: invoices.issuedVatRegistered,
            })
            .from(invoices)
            .where(
              and(
                ctx.orgId
                  ? eq(invoices.organizationId, ctx.orgId)
                  : eq(invoices.userId, userId),
                ne(invoices.status, "deleted"),
              ),
            ),
        ]);
      const choices = readVatChoices(user.accountingVatChoices, input.provider);
      const registered = [
        profile?.vatRegistered === true,
        ...issued.flatMap((row) => row.registered ?? []),
      ];
      const rates = [
        ...templates.map((template) => Number(template.vatRate ?? 25)),
        ...issued.map((row) => Number(row.rate ?? 25)),
      ]
        .filter((rate) => rate !== 0 && rate !== 25)
        .map((rate): VatCase => `rate_${rate}`);
      const cases: VatCase[] = [
        ...ZERO_VAT_CASES.filter((vatCase) =>
          registered.includes(vatCase !== "not_registered"),
        ),
        ...(registered.includes(true) ? new Set(rates) : []),
      ];
      return {
        /** e-conomic: the product the options belong to. */
        productNumber:
          input.provider === "economic"
            ? (input.productNumber ?? user.economicDefaultProductNumber ?? null)
            : null,
        cases: cases.map((vatCase) => {
          const options = optionsFor(vatCase).filter(
            (option) => option.rate === vatCaseRate(vatCase),
          );
          const saved = choices[vatCase];
          const result = chooseVatOption({
            provider: input.provider,
            vatCase,
            options,
            saved,
            defaultId,
          });
          return {
            vatCase,
            rate: vatCaseRate(vatCase),
            options,
            selectedId: result.status === "ok" ? result.option.id : null,
            savedId: saved?.id ?? null,
            /** e-conomic: the product of the saved choice. */
            savedProduct:
              input.provider === "economic"
                ? (parseEconomicVatId(saved?.id)?.productNumber ?? null)
                : null,
          };
        }),
      };
    }),

  /** Remembers where a situation is booked; null forgets the choice. */
  choose: subscribedOrgAdminProcedure
    .input(
      z.object({
        provider: providerInput,
        vatCase: vatCaseInput,
        id: z.string().min(1).max(255).nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { provider, vatCase, id } = input;
      const userId = ctx.session.user.id;
      const column = users.accountingVatChoices;
      if (id === null) {
        await ctx.db
          .update(users)
          .set({
            accountingVatChoices: sql`${column} #- ARRAY[${provider}, ${vatCase}]::text[]`,
            updatedAt: new Date(),
          })
          .where(eq(users.id, userId));
        return { success: true };
      }
      const user = await loadUser(ctx.db, userId);
      const { optionsFor } = await loadOptions(
        ctx.db,
        user,
        provider,
        parseEconomicVatId(id)?.productNumber,
      );
      const option = optionsFor(vatCase).find(
        (o) => o.id === id && o.rate === vatCaseRate(vatCase),
      );
      if (!option) {
        throw badRequest(
          await tr("serverErrors", "integrations.vat.optionGone", {
            provider: PROVIDER_NAMES[provider],
          }),
        );
      }
      const choice = { [vatCase]: { id, vatCode: option.vatCode } };
      await ctx.db
        .update(users)
        .set({
          // Merged in one statement, so two choices at once both survive.
          accountingVatChoices: sql`jsonb_set(coalesce(${column}, '{}'::jsonb), ARRAY[${provider}]::text[], coalesce(${column} -> ${provider}::text, '{}'::jsonb) || ${JSON.stringify(choice)}::jsonb)`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
      return { success: true };
    }),

  /**
   * What the export dialogs must ask about the given invoices. Only the
   * database is read; invoices without questions are left out.
   */
  questions: moduleReadProcedure("invoices")
    .input(
      z.object({
        provider: providerInput,
        invoiceIds: z.array(z.string().uuid()).max(500),
      }),
    )
    .query(async ({ ctx, input }) => {
      if (input.invoiceIds.length === 0) return [];
      const userId = ctx.session.user.id;
      const own = ctx.orgId
        ? eq(invoices.organizationId, ctx.orgId)
        : eq(invoices.userId, userId);
      const rows = await ctx.db.query.invoices.findMany({
        where: and(
          inArray(invoices.id, input.invoiceIds),
          own,
          ne(invoices.status, "deleted"),
          await accessibleClientsFilter(
            ctx.db,
            userId,
            ctx.orgId,
            invoices.clientId,
          ),
        ),
        with: {
          client: { columns: { country: true, cvrNumber: true } },
          lines: true,
          timeEntries: { columns: { id: true } },
        },
      });
      const creditedIds = rows.flatMap((row) =>
        row.kind === "credit_note" && row.relatedInvoiceId
          ? [row.relatedInvoiceId]
          : [],
      );
      const credited = creditedIds.length
        ? await ctx.db.query.invoices.findMany({
            where: and(inArray(invoices.id, creditedIds), own),
            with: { lines: true },
          })
        : [];
      const profile = await ctx.db.query.companyProfiles.findFirst({
        where: ctx.orgId
          ? eq(companyProfiles.organizationId, ctx.orgId)
          : eq(companyProfiles.userId, userId),
        columns: { vatRegistered: true },
      });
      const attempts = await openDraftAttempts(ctx.db, input.provider, rows);

      return rows.flatMap((row) => {
        const isCreditNote = row.kind === "credit_note";
        const original =
          credited.find((invoice) => invoice.id === row.relatedInvoiceId) ??
          null;
        const client = Array.isArray(row.client) ? row.client[0] : row.client;
        const needsSupplyType =
          !!client &&
          parseVatTreatment(row.vatTreatment) !== "standard" &&
          resolveOnlySupplyType(
            row.issuedVatRegistered ?? profile?.vatRegistered === true,
            { ...row, isCreditNote, client },
          );
        const known = knownSupplyType(row, original);
        // An earlier answer can be changed; what the lines show is certain.
        const asksSupplyType =
          needsSupplyType && (!known || !!row.vatSupplyType);
        const attempt = isExportedTo(input.provider, row)
          ? undefined
          : attempts.find((a) => a.invoiceId === row.id && !a.isRunning);
        if (!asksSupplyType && !isCreditNote && !attempt) return [];
        const originalExported = isExportedTo(input.provider, original);
        return [
          {
            invoiceId: row.id,
            invoiceNumber: row.invoiceNumber,
            /** An earlier export may have made a draft that is not linked. */
            earlierAttemptId: attempt?.id ?? null,
            supplyType: asksSupplyType
              ? {
                  suggested: known,
                  /** A linked credit note is booked where its invoice was. */
                  onlyWithoutLink: isCreditNote && originalExported,
                }
              : null,
            creditNote: isCreditNote
              ? {
                  originalNumber: original?.invoiceNumber ?? null,
                  originalExported,
                }
              : null,
          },
        ];
      });
    }),
});

/** Is "services or goods" what the invoice's VAT situation is missing? */
function resolveOnlySupplyType(
  vatRegistered: boolean,
  invoice: {
    vatTreatment: string | null;
    isCreditNote: boolean;
    client: { country: string | null; cvrNumber: string | null };
  },
): boolean {
  const result = resolveVatCase({
    // The treatment sets the rate to 0; only the registration matters here.
    totals: { showVat: vatRegistered, vatRate: 0 },
    vatTreatment: invoice.vatTreatment,
    isCreditNote: invoice.isCreditNote,
    supplyType: null,
    client: invoice.client,
  });
  return result.kind === "problem" && result.problem === "supplyTypeNeeded";
}
