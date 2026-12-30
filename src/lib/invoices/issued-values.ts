import { eq } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { loadInvoiceSettings } from "@/lib/invoice-pdf";
import {
  addDaysToDateStr,
  copenhagenToday,
  entryDateFromStr,
  toCopenhagenDateStr,
} from "@/lib/time/copenhagen";

type Db = Pick<typeof dbType, "select" | "query">;
type InvoiceRow = typeof invoices.$inferSelect;

/**
 * Det, en faktura låser, når den udstedes: momssats, valuta og
 * momsregistrering. Uden dem ville en gammel faktura skifte beløb, når
 * skabelonen eller virksomhedsprofilen ændres.
 */
export async function loadIssuedVatValues(
  db: Db,
  scope: {
    userId: string;
    organizationId: string | null;
    templateId?: string | null;
  },
) {
  const { companyProfile, template, currency } = await loadInvoiceSettings(
    db,
    scope,
  );
  return {
    issuedVatRate: template?.vatRate || "25.00",
    issuedCurrency: currency || template?.currency || "DKK",
    issuedVatRegistered: companyProfile?.vatRegistered === true,
  };
}

const DAY_MS = 86_400_000;

/**
 * Datoerne for en kladde, der udstedes i dag. En kladde får sin
 * oprettelsesdag som fakturadato; udstedes den senere, følger datoen med, og
 * forfaldsdatoen flyttes lige så langt. En dato, brugeren har valgt til en
 * anden dag end oprettelsesdagen, røres ikke.
 */
export function issuedDates(
  invoice: Pick<InvoiceRow, "issueDate" | "dueDate" | "createdAt">,
  today: string = copenhagenToday(),
): { issueDate: Date; dueDate: Date | null } {
  const { issueDate, dueDate } = invoice;
  const dated = toCopenhagenDateStr(issueDate);
  if (dated !== toCopenhagenDateStr(invoice.createdAt) || today <= dated) {
    return { issueDate, dueDate };
  }
  const issued = entryDateFromStr(today);
  const days = Math.round(
    (issued.getTime() - entryDateFromStr(dated).getTime()) / DAY_MS,
  );
  return {
    issueDate: issued,
    // Regnet i datoer: et klokkeslæt på en ældre kladde kan ellers lægge
    // forfaldsdatoen før fakturadatoen.
    dueDate:
      dueDate &&
      entryDateFromStr(addDaysToDateStr(toCopenhagenDateStr(dueDate), days)),
  };
}

/** Alle værdier for en kladde, der udstedes nu. */
export async function issuedValues(
  db: Db,
  invoice: Pick<
    InvoiceRow,
    "organizationId" | "templateId" | "issueDate" | "dueDate" | "createdAt"
  >,
  userId: string,
) {
  return {
    ...issuedDates(invoice),
    ...(await loadIssuedVatValues(db, {
      userId,
      organizationId: invoice.organizationId,
      templateId: invoice.templateId,
    })),
  };
}

/**
 * Lås værdierne på en faktura, der netop er udstedt i samme transaktion.
 * `keepDueDate`: brugeren satte forfaldsdatoen i samme kald.
 * `keepDates`: fakturaen er sendt fra appen med netop de datoer.
 */
export async function storeIssuedValues(
  tx: Db & Pick<typeof dbType, "update">,
  invoice: InvoiceRow,
  userId: string,
  opts: { keepDueDate?: boolean; keepDates?: boolean } = {},
): Promise<InvoiceRow> {
  const values = await issuedValues(tx, invoice, userId);
  if (opts.keepDates) values.issueDate = invoice.issueDate;
  if (opts.keepDates || opts.keepDueDate) values.dueDate = invoice.dueDate;
  const [stored] = await tx
    .update(invoices)
    .set(values)
    .where(eq(invoices.id, invoice.id))
    .returning();
  return stored;
}
