import { and, eq } from "drizzle-orm";
import { toIntlLocale } from "@/i18n/format-locale";
import type { db as appDb } from "@/lib/db";
import { emailPreferences, invoiceTemplates, users } from "@/lib/db/schema";
import { sendFirstInvoiceEmail } from "@/lib/email/engagement";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { invoiceDate } from "@/lib/invoices/invoice-date";
import { ownedBy } from "@/lib/trpc/scope";

type Queryable = Pick<typeof appDb, "query">;
interface Owner {
  userId: string;
  orgId: string | null;
}

export function addDays(base: Date, days: number): Date {
  // UTC-aritmetik: fakturadatoer gemmes som UTC-midnat, så resultatet må
  // ikke afhænge af processens TZ eller sommertid (#649)
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

/**
 * Forfaldsdato (#201): den valgte dato, ellers `from` plus betalingsfristen
 * fra kunden, den valgte skabelon (eller standardskabelonen) eller 14 dage.
 */
export async function resolveDueDate(
  db: Queryable,
  owner: Owner,
  opts: {
    dueDate: string | undefined;
    from: Date;
    clientTerms: number | null;
    templateId?: string | null;
  },
): Promise<Date> {
  if (opts.dueDate) return invoiceDate(opts.dueDate);
  let terms = opts.clientTerms;
  if (terms == null) {
    const template = await db.query.invoiceTemplates.findFirst({
      where: and(
        ownedBy(invoiceTemplates, owner),
        opts.templateId
          ? eq(invoiceTemplates.id, opts.templateId)
          : eq(invoiceTemplates.isDefault, true),
      ),
      columns: { paymentTermsDays: true },
    });
    terms = template?.paymentTermsDays ?? null;
  }
  return addDays(opts.from, terms ?? 14);
}

/**
 * Mailen om den første faktura, hvis milepælsmails er slået til. En fejl
 * logges og vælter aldrig oprettelsen.
 */
export async function sendFirstInvoiceMilestone(
  db: Queryable,
  { userId, orgId }: Owner,
  invoice: { invoiceNumber: string; amount: number; clientName: string },
): Promise<void> {
  try {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });
    const prefs = await db.query.emailPreferences.findFirst({
      where: eq(emailPreferences.userId, userId),
    });
    if (!user || prefs?.onboardingMilestones === false) return;

    const amount = new Intl.NumberFormat(
      toIntlLocale(await getRecipientLocale({ userId })),
      {
        style: "currency",
        currency: "DKK",
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      },
    ).format(invoice.amount);

    await sendFirstInvoiceEmail({
      to: user.email,
      userName: user.name || "der",
      invoiceNumber: invoice.invoiceNumber,
      amount,
      clientName: invoice.clientName,
      userId,
      organizationId: orgId ?? undefined,
    });
  } catch (error) {
    console.error("Failed to send first invoice email:", error);
  }
}
