/** Finds out which column of a file goes into which field. */
import da from "@/i18n/messages/da/sharedExport.json";
import de from "@/i18n/messages/de/sharedExport.json";
import en from "@/i18n/messages/en/sharedExport.json";
import es from "@/i18n/messages/es/sharedExport.json";
import {
  CLIENT_COLUMNS,
  type CSVColumn,
  headerSlug,
  INVOICE_COLUMNS,
  PREPAID_COLUMNS,
  PROJECT_COLUMNS,
  TASK_COLUMNS,
  TIME_ENTRY_COLUMNS,
  translateHeader,
} from "@/lib/utils/csv-export";

export type ImportType =
  | "clients"
  | "projects"
  | "tasks"
  | "invoices"
  | "prepaidPackages"
  | "timeEntries";

/** The fields each import saves, the required ones first. */
export const IMPORT_FIELDS: Record<ImportType, string[]> = {
  clients: [
    "name",
    "email",
    "phone",
    "company",
    "address",
    "city",
    "postalCode",
    "country",
    "cvrNumber",
    "notes",
    "defaultHourlyRate",
  ],
  projects: [
    "name",
    "clientName",
    "description",
    "hourlyRate",
    "fixedPrice",
    "status",
  ],
  tasks: [
    "title",
    "description",
    "projectName",
    "clientName",
    "status",
    "priority",
    "deadline",
    "estimatedMinutes",
  ],
  invoices: [
    "invoiceNumber",
    "clientName",
    "amount",
    "issueDate",
    "status",
    "dueDate",
    "paidDate",
    "notes",
  ],
  prepaidPackages: [
    "name",
    "clientName",
    "totalHours",
    "hourlyRate",
    "purchaseDate",
    "usedHours",
    "expiryDate",
  ],
  timeEntries: ["date", "hours", "description", "projectName", "clientName"],
};

const EXPORT_COLUMNS: Record<ImportType, CSVColumn[]> = {
  clients: CLIENT_COLUMNS,
  projects: PROJECT_COLUMNS,
  tasks: TASK_COLUMNS,
  invoices: INVOICE_COLUMNS,
  prepaidPackages: PREPAID_COLUMNS,
  timeEntries: TIME_ENTRY_COLUMNS,
};

/** The browser only has the texts of the page's language, but a file can be in another. */
const EXPORT_HEADERS: Record<string, string>[] = [da, en, de, es].map(
  (texts) => texts.headers,
);

/** Names used by our templates and by other programs. */
const ALIASES: Record<string, string[]> = {
  name: ["navn", "name"],
  email: ["email", "e-mail"],
  phone: ["telefon", "phone", "tlf"],
  company: ["virksomhed", "company", "firma"],
  cvrNumber: ["cvr"],
  address: ["adresse", "address"],
  city: ["by", "city"],
  postalCode: ["postnr", "postal code", "postal_code"],
  country: ["land", "country"],
  notes: ["noter", "notes"],
  defaultHourlyRate: ["timepris", "rate"],
  title: ["titel", "title"],
  description: ["beskrivelse", "description", "kommentar"],
  clientName: ["klient", "client", "kunde"],
  projectName: ["projekt", "project"],
  hourlyRate: ["timepris", "hourly rate", "hourly_rate"],
  fixedPrice: ["fast pris", "fixed price", "fixed_price"],
  status: ["status"],
  priority: ["prioritet", "priority"],
  deadline: ["deadline"],
  estimatedMinutes: ["estimeret (min)"],
  invoiceNumber: ["fakturanummer", "invoice number", "invoice_number"],
  amount: ["beløb", "amount"],
  issueDate: ["udstedelsesdato", "issue date", "issue_date"],
  dueDate: ["forfaldsdato", "due date", "due_date"],
  paidDate: ["betalt dato", "paid date", "paid_date"],
  totalHours: ["total timer", "total hours", "total_hours"],
  usedHours: ["brugt timer", "used hours", "used_hours"],
  purchaseDate: ["købsdato", "purchase date", "purchase_date"],
  expiryDate: ["udløbsdato", "expiry date", "expiry_date"],
  date: ["dato", "date"],
  hours: ["timer", "hours", "tid"],
};

/** Our templates mark a required column with a star. */
const clean = (header: string) =>
  header
    .trim()
    .replace(/\s*\*$/, "")
    .toLowerCase();

/** The names the column has in our own export, in all the languages above and the page's. */
function exportNames(type: ImportType, field: string): string[] {
  const column = EXPORT_COLUMNS[type].find((c) => c.key === field);
  if (!column) return [];
  const slug = headerSlug(column.header);
  return [
    translateHeader(column.header),
    ...EXPORT_HEADERS.map((headers) => headers[slug]),
  ].map(clean);
}

/**
 * The column of the file for each field, where there is one. The exact name wins over a
 * part of a name.
 */
export function matchColumns(
  headers: string[],
  type: ImportType,
): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const field of IMPORT_FIELDS[type]) {
    const names = [...exportNames(type, field), ...ALIASES[field]];
    const header = headers.find((h) => names.includes(clean(h)));
    if (header) mapping[field] = header;
  }
  for (const field of IMPORT_FIELDS[type]) {
    if (mapping[field]) continue;
    const header = headers.find((h) =>
      ALIASES[field].some((name) => clean(h).includes(name)),
    );
    if (header) mapping[field] = header;
  }
  return mapping;
}
