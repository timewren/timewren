import { and, eq, gte, inArray } from "drizzle-orm";
import { getCompanySettings } from "@/lib/company-settings";
import { companyProfiles, invoices, invoiceTemplates } from "@/lib/db/schema";
import { ISSUED_INVOICE_STATUSES } from "@/lib/invoices/issued-status";
import { invoicePdfTotals } from "@/lib/invoices/pdf-totals";
import {
  addDaysToDateStr,
  copenhagenTodayAnchor,
  entryDateFromStr,
} from "@/lib/time/copenhagen";
import {
  computeVatOverview,
  getPeriodToSettle,
  type VatPeriodKind,
} from "@/lib/vat/compute";
import { moduleReadProcedure, router } from "../trpc";

/** Valid non-exempt VAT periods. Matches compute.ts `VatPeriodKind`. */
const VAT_PERIOD_KINDS: readonly VatPeriodKind[] = [
  "monthly",
  "quarterly",
  "semi_annual",
] as const;

export const vatRouter = router({
  /**
   * Return VAT (moms) overview for the authenticated user.
   *
   * Reads the VAT period (`companyProfiles.vatPeriod` when the org has a
   * company profile, else `users.vatPeriod`) to select the cadence:
   *   - 'monthly' / 'quarterly' / 'semi_annual' → normal overview
   *   - 'none' → returns `{ isVatExempt: true }` (widget shows friendly state)
   *   - null/unset → defaults to 'quarterly' (Danish freelancer default)
   *
   * Issued invoices and credit notes count with the VAT their PDF shows:
   * reverse charge, export, 0 % templates and a business without VAT
   * registration add none. Drafts and deleted invoices are excluded.
   */
  getVatOverview: moduleReadProcedure("invoices").query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    // The org's company profile when it has one, else the user's row
    const { vatPeriod: stored } = await getCompanySettings(ctx.db, {
      userId,
      orgId: ctx.orgId,
    });

    if (stored === "none") {
      return { isVatExempt: true as const };
    }

    const vatPeriod: VatPeriodKind =
      stored && VAT_PERIOD_KINDS.includes(stored as VatPeriodKind)
        ? (stored as VatPeriodKind)
        : "quarterly";

    const today = copenhagenTodayAnchor(); // dansk dato uanset proces-TZ (#649)

    // The year for the total, and the period to settle, which can be in the
    // previous year. A day of margin; computeVatOverview decides by date.
    const { from } = getPeriodToSettle(today, vatPeriod);
    const yearStart = `${today.getFullYear()}-01-01`;
    const start = entryDateFromStr(
      addDaysToDateStr(from < yearStart ? from : yearStart, -1),
    );

    const [rows, templates, companyProfile] = await Promise.all([
      ctx.db
        .select({
          issueDate: invoices.issueDate,
          amount: invoices.amount,
          templateId: invoices.templateId,
          vatTreatment: invoices.vatTreatment,
          issuedVatRate: invoices.issuedVatRate,
          issuedVatRegistered: invoices.issuedVatRegistered,
        })
        .from(invoices)
        .where(
          and(
            ctx.orgId
              ? eq(invoices.organizationId, ctx.orgId)
              : eq(invoices.userId, userId),
            inArray(invoices.status, [...ISSUED_INVOICE_STATUSES]),
            gte(invoices.issueDate, start),
          ),
        ),
      ctx.db.query.invoiceTemplates.findMany({
        where: ctx.orgId
          ? eq(invoiceTemplates.organizationId, ctx.orgId)
          : eq(invoiceTemplates.userId, userId),
        columns: { id: true, isDefault: true, vatRate: true, currency: true },
      }),
      ctx.db.query.companyProfiles.findFirst({
        where: ctx.orgId
          ? eq(companyProfiles.organizationId, ctx.orgId)
          : eq(companyProfiles.userId, userId),
        columns: { vatRegistered: true },
      }),
    ]);

    const invoiceData = rows.map((invoice) => {
      const { subtotal, vatAmount } = invoicePdfTotals({
        invoice,
        companyProfile,
        template: templates.find((t) =>
          invoice.templateId ? t.id === invoice.templateId : t.isDefault,
        ),
      });
      return {
        issueDate: invoice.issueDate,
        amountExVat: subtotal,
        vat: vatAmount,
      };
    });

    return {
      isVatExempt: false as const,
      ...computeVatOverview({ invoices: invoiceData, today, vatPeriod }),
    };
  }),
});
