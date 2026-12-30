/**
 * Dinero API Integration
 * Documentation: https://api.dinero.dk/docs
 */

import { syncT } from "@/i18n/sync-text";
import {
  bookedRounding,
  dineroRoundingLimit,
  type InvoicedAmount,
  isPaidButRounding,
  type ReadInvoice,
  readDueDate,
} from "@/lib/invoices/provider-check";
import { addDaysToDateStr } from "@/lib/time/copenhagen";
import {
  BaseIntegration,
  type ConnectionResult,
  fetchWithTimeout,
  IntegrationError,
} from "./base";
import type { ProviderError } from "./provider-error";

// Source: Dinero swagger ContactCreateModel.
// Required: CountryKey, IsMember, IsPerson, Name, UseCvr.
export interface DineroContact {
  contactGuid?: string;
  /** Our client id, so a contact can be found again after a timeout. */
  externalReference?: string;
  name: string;
  street?: string;
  zipCode?: string;
  city?: string;
  countryKey: string; // required — "DK", "GB", etc.
  phone?: string;
  email?: string;
  webpage?: string;
  attPerson?: string;
  vatNumber?: string; // CVR number
  ean?: string;
  isPerson: boolean;
  isMember: boolean; // required — association membership, false for businesses
  useCvr: boolean; // required — true when vatNumber is a Danish CVR
  paymentConditionType?: "Netto" | "NettoCash" | "CurrentMonthOut" | "Paid";
  paymentConditionNumberOfDays?: number;
}

// Source: Dinero swagger EntryAccountReadModel.
// GET /v1/{orgId}/accounts/entry returns the organization's chart of accounts.
export interface DineroAccount {
  accountNumber: number;
  name: string;
  description?: string;
  // Legacy derived type (income/expense/…). Populated for back-compat; for
  // new code, trust `category` and `vatCode` from Dinero.
  accountType: "income" | "expense" | "asset" | "liability" | "equity";
  isActive: boolean;
  // Category names exactly as Dinero returns them. "Turnover" = revenue
  // accounts valid for invoice lines.
  category?:
    | "Turnover"
    | "Variable Expenses"
    | "Salary"
    | "Sales Expenses"
    | "Property Expenses"
    | "Administration Expenses"
    | "Travel Expenses"
    | "Depreciation"
    | "Interest Income"
    | "Interest Expenses"
    | "Property"
    | "Turnover Assets"
    | "Financial Assets"
    | "Receivables"
    | "Liquid Assets"
    | "Equity"
    | "Long Term Debt"
    | "Short Term Debt"
    | "Vat Due"
    | "Salary Due"
    | "Analysis"
    | "Not Set"
    | "Tax"
    | "Charge"
    | "IntangibleProperty";
  categoryName?: string; // Danish display name
  vatCode?: string; // e.g. "U25" (sales 25%) or "I25" (purchase 25%)
  isHidden?: boolean;
  isDefaultSalesAccount?: boolean;
}

export interface DineroInvoice {
  guid?: string;
  timestamp?: string; // concurrency token returned by Dinero, needed for book/email
  number?: number;
  contactGuid: string;
  currency: string;
  language: string;
  externalReference?: string;
  description?: string;
  comment?: string;
  date: string;
  /** Dinero has no due date on create; it is the date plus these days. */
  paymentConditionType?: "Netto" | "NettoCash" | "CurrentMonthOut" | "Paid";
  paymentConditionNumberOfDays?: number;
  productLines: DineroProductLine[];
  /** Credit notes only: the guid of the invoice it credits. */
  creditNoteFor?: string;
  status?: "Draft" | "Booked";
  /** Read only: when the draft was deleted. Dinero still answers it. */
  deletedAt?: string | null;
  /** Read only: Draft, Booked, Paid, Overpaid (OverPaid in the docs) or Overdue. */
  paymentStatus?: string;
  totalExclVat?: number;
  totalVat?: number;
  totalInclVat?: number;
}

/** Credit notes have their own endpoints with the same shape. */
export type DineroVoucherKind = "invoice" | "creditNote";

const VOUCHER_PATH: Record<DineroVoucherKind, string> = {
  invoice: "invoices",
  creditNote: "sales/creditnotes",
};

/** The lines Dinero calculates VAT of; a text line has no amount. */
const countProductLines = ({ productLines }: DineroInvoice): number =>
  productLines.filter((line) => line.lineType !== "Text").length;

/** Dinero has its own type for payment on the invoice date, without days. */
export const dineroPaymentTerms = (days: number) =>
  days === 0
    ? { paymentConditionType: "NettoCash" as const }
    : {
        paymentConditionType: "Netto" as const,
        paymentConditionNumberOfDays: days,
      };

/** Dinero answers the invoice date and the days, not the due date itself. */
function dineroDueDate(invoice: DineroInvoice): string | undefined {
  const date = readDueDate(invoice.date);
  if (invoice.paymentConditionType === "NettoCash") return date;
  const days = invoice.paymentConditionNumberOfDays;
  return date &&
    invoice.paymentConditionType === "Netto" &&
    Number.isInteger(days)
    ? addDaysToDateStr(date, days as number)
    : undefined;
}

/** The amounts and due date, and what decides how the amounts were rounded. */
export const readDineroInvoice = (invoice: DineroInvoice): ReadInvoice => ({
  amounts: {
    net: invoice.totalExclVat,
    vat: invoice.totalVat,
    total: invoice.totalInclVat,
    currency: invoice.currency,
  },
  productLines: countProductLines(invoice),
  dueDate: dineroDueDate(invoice),
});

const isPaidStatus = ({ paymentStatus }: DineroInvoice): boolean =>
  // The API answers "Overpaid"; its documentation says "OverPaid".
  ["paid", "overpaid"].includes(paymentStatus?.toLowerCase() ?? "");

/**
 * Whether the user has deleted the draft in Dinero, which answers it as before,
 * only with a date in `DeletedAt`. Never true for anything but an unpaid draft,
 * or without a real date (.NET's empty one is year 1).
 */
export const isDeletedDineroDraft = (invoice: DineroInvoice): boolean =>
  invoice.status === "Draft" &&
  !isPaidStatus(invoice) &&
  typeof invoice.deletedAt === "string" &&
  Date.parse(invoice.deletedAt) > 0;

/** A sales account with the VAT its lines get. */
export interface DineroAccountVat {
  accountNumber: number;
  name: string;
  /** Null for an account without VAT. */
  vatCode: string | null;
  vatName: string | null;
  /** Percent. */
  rate: number;
}

/** ContactUpdateModel: a PUT replaces the contact, so all fields are sent. */
const CONTACT_UPDATE_FIELDS = [
  "externalReference",
  "name",
  "street",
  "zipCode",
  "city",
  "countryKey",
  "phone",
  "email",
  "webpage",
  "attPerson",
  "vatNumber",
  "eanNumber",
  "sENumber",
  "pNumber",
  "paymentConditionType",
  "paymentConditionNumberOfDays",
  "isPerson",
  "isMember",
  "memberNumber",
  "useCvr",
  "companyTypeKey",
  "invoiceMailOutOptionKey",
  "preferredInvoiceLanguageKey",
  "preferredInvoiceCurrencyKey",
] as const;

// Source: Dinero swagger InvoiceLinesCreateModel
// https://api.dinero.dk/openapi/v1/swagger.json
export type DineroLineUnit =
  | "hours"
  | "parts"
  | "km"
  | "day"
  | "week"
  | "month"
  | "kilogram"
  | "cubicMetre"
  | "set"
  | "litre"
  | "box"
  | "case"
  | "carton"
  | "metre"
  | "package"
  | "shipment"
  | "squareMetre"
  | "session"
  | "tonne";

export interface DineroProductLine {
  // Required by Dinero API: AccountNumber, BaseAmountValue, Discount, Quantity.
  description: string;
  comments?: string;
  quantity: number;
  unit?: DineroLineUnit;
  baseAmountValue: number;
  discount: number; // 0-100, percentage. Required — send 0 when no discount.
  taxAmount?: number;
  totalAmount?: number;
  accountNumber?: number;
  lineType?: "Product" | "Text";
  productGuid?: string;
}

export interface DineroProduct {
  productGuid: string;
  name: string;
  productNumber: string | null;
  baseAmountValue: number;
  accountNumber: number | null;
  unit: DineroLineUnit | null;
  externalReference: string | null;
  comment: string | null;
}

const CONTACT_FIELDS = [
  "contactGuid",
  "externalReference",
  "name",
  "street",
  "zipCode",
  "city",
  "countryKey",
  "phone",
  "email",
  "webpage",
  "attPerson",
  "vatNumber",
  "isPerson",
] as const;

/** Without `fields` Dinero answers only with number and name. */
const ACCOUNT_FIELDS = "AccountNumber,Name,VatCode,Category,IsHidden";

/** Without `fields` Dinero answers only with guid and name. */
const PRODUCT_FIELDS =
  "ProductGuid,Name,ProductNumber,BaseAmountValue,AccountNumber,Unit,ExternalReference";

/** Dinero answers with PascalCase or the casing asked for in `fields`. */
function lowerFirstKeys(raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [
      key.charAt(0).toLowerCase() + key.slice(1),
      value,
    ]),
  );
}

/** The one place a contact from Dinero gets our shape. */
function toDineroContact(raw: Record<string, unknown>): DineroContact {
  const values = lowerFirstKeys(raw);
  const text = (field: string) => {
    const value = values[field];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  return {
    contactGuid: text("contactGuid"),
    externalReference: text("externalReference"),
    name: text("name") ?? "",
    street: text("street"),
    zipCode: text("zipCode"),
    city: text("city"),
    countryKey: text("countryKey") ?? "",
    phone: text("phone"),
    email: text("email"),
    webpage: text("webpage"),
    attPerson: text("attPerson"),
    vatNumber: text("vatNumber"),
    isPerson: values.isPerson === true,
    isMember: values.isMember === true,
    useCvr: values.useCvr === true,
  };
}

/** "DK 12 34 56 78" and "12345678" are the same Danish number. */
function normalizeVat(value: string | undefined): string {
  return (value ?? "")
    .replace(/[^0-9a-z]/gi, "")
    .toUpperCase()
    .replace(/^DK(?=\d{8}$)/, "");
}

export class DineroIntegration extends BaseIntegration {
  protected integrationName = "Dinero";
  private apiKey: string;
  private organizationId: string;
  private baseUrl = "https://api.dinero.dk/v1";

  constructor(apiKey: string, organizationId: string) {
    super();
    if (!apiKey) {
      throw new Error(syncT("integrations.dinero.keyRequired"));
    }
    if (!organizationId) {
      throw new Error(syncT("integrations.dinero.orgIdRequired"));
    }
    this.apiKey = apiKey;
    this.organizationId = organizationId;
  }

  protected knownErrorText({ codes, texts }: ProviderError) {
    const says = (code: string, text: RegExp) =>
      codes.includes(code) || texts.some((t) => text.test(t));
    if (says("101", /invalid vat ?number/i)) {
      return syncT("integrations.dinero.vatNumberRefused");
    }
    // An unknown invoice or credit note, or perhaps one in another company.
    if (says("63", /invalid invoiceguid/i)) {
      return syncT("integrations.dinero.voucherNotFound");
    }
    return says("40", /^not found\.?$/i)
      ? syncT("integrations.dinero.notFound")
      : undefined;
  }

  /** Dinero documents code 40 for "Not found"; a gateway does not send it. */
  protected isOwnNotFound({ codes }: ProviderError) {
    return codes.includes("40");
  }

  /** The Dinero organization (account) this client talks to. */
  getOrganizationId(): string {
    return this.organizationId;
  }

  /**
   * The organization's id as Dinero answers it, or undefined when the login
   * does not reach the organization (any longer).
   */
  async getConnectedOrganizationId(): Promise<string | undefined> {
    return this.fetchWithRetry(
      `${this.baseUrl}/organizations`,
      { headers: this.getHeaders() },
      async (response) => {
        const data: unknown = await response.json();
        return (Array.isArray(data) ? data : [])
          .map((row) => String(lowerFirstKeys(row).id))
          .find((id) => id === this.organizationId);
      },
    );
  }

  /**
   * Makes a harmless call unless one has succeeded, so that a refused login is
   * found, and renewed, before a write whose result must be certain.
   */
  async ensureLogin(): Promise<void> {
    if (!this.hasAnswered) await this.getContacts(0, 1);
  }

  updateApiKey(newKey: string): void {
    this.apiKey = newKey;
  }

  /**
   * Test connection to Dinero API
   */
  async testConnection(): Promise<ConnectionResult> {
    return this.probe(() =>
      fetchWithTimeout(
        `${this.baseUrl}/${this.organizationId}/contacts?page=0&pageSize=1`,
        { headers: this.getHeaders() },
      ),
    );
  }

  /**
   * Get contacts from Dinero.
   * @param queryFilter - optional server-side search string (Dinero filters by name/vatNumber)
   */
  async getContacts(
    page = 0,
    pageSize = 100,
    queryFilter?: string,
  ): Promise<DineroContact[]> {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    // Without `fields` Dinero returns only name and GUID.
    params.set("fields", CONTACT_FIELDS.join(","));
    if (queryFilter) {
      params.set("queryFilter", queryFilter);
    }
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/contacts?${params.toString()}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        const rows: Record<string, unknown>[] =
          data.Collection ?? data.collection ?? [];
        return rows.map(toDineroContact);
      },
    );
  }

  /** All contacts, page by page. */
  async getAllContacts(): Promise<DineroContact[]> {
    const pageSize = 100;
    const all: DineroContact[] = [];
    for (let page = 0; page < 50; page++) {
      const chunk = await this.getContacts(page, pageSize);
      all.push(...chunk);
      if (chunk.length < pageSize) break;
    }
    return all;
  }

  /**
   * Get a single contact by GUID
   */
  async getContact(contactGuid: string): Promise<DineroContact> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/contacts/${contactGuid}`,
      { headers: this.getHeaders() },
      async (response) => toDineroContact(await response.json()),
    );
  }

  /**
   * Find contact by VAT number (CVR).
   * Uses server-side queryFilter to avoid fetching the entire contacts list.
   * A Danish number may be stored with or without "DK", so both are tried.
   */
  async findContactByVat(vatNumber: string): Promise<DineroContact | null> {
    // Dinero queryFilter syntax: `PropertyName op 'value'`
    const wanted = normalizeVat(vatNumber);
    const forms = /^\d{8}$/.test(wanted) ? [wanted, `DK${wanted}`] : [wanted];
    for (const form of forms) {
      const contacts = await this.getContacts(0, 100, `VatNumber eq '${form}'`);
      const match = contacts.find((c) => normalizeVat(c.vatNumber) === wanted);
      if (match) return match;
    }
    return null;
  }

  /** Find a contact we created earlier, by our client id. */
  async findContactByReference(
    reference: string,
  ): Promise<DineroContact | null> {
    const contacts = await this.getContacts(
      0,
      10,
      `ExternalReference eq '${reference}'`,
    );
    return contacts.find((c) => c.externalReference === reference) || null;
  }

  /**
   * Find a draft from an earlier attempt, by the reference we sent with it.
   * The timestamp is needed to book it. One the user has deleted is no draft.
   */
  async findDraftByReference(
    reference: string,
    contactGuid: string,
    kind: DineroVoucherKind = "invoice",
  ): Promise<DineroInvoice | null> {
    const params = new URLSearchParams({
      fields: "guid,externalReference,contactGuid,status",
      queryFilter: `ExternalReference eq '${reference.replace(/'/g, "")}'`,
    });
    const rows = await this.fetchWithRetry(
      `${this.voucherUrl(kind)}?${params}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return (data.Collection ?? data.collection ?? []) as Record<
          string,
          unknown
        >[];
      },
    );
    for (const row of rows.map(lowerFirstKeys)) {
      if (
        row.externalReference !== reference ||
        row.contactGuid !== contactGuid ||
        row.status !== "Draft" ||
        typeof row.guid !== "string"
      ) {
        continue;
      }
      const draft = await this.getVoucher(row.guid, kind);
      if (!isDeletedDineroDraft(draft)) return draft;
    }
    return null;
  }

  private voucherUrl(kind: DineroVoucherKind): string {
    return `${this.baseUrl}/${this.organizationId}/${VOUCHER_PATH[kind]}`;
  }

  /** An invoice or credit note with its lines and totals. */
  async getVoucher(
    guid: string,
    kind: DineroVoucherKind,
  ): Promise<DineroInvoice> {
    return this.fetchWithRetry(
      `${this.voucherUrl(kind)}/${guid}`,
      { headers: this.getHeaders() },
      async (response) => {
        const raw = lowerFirstKeys(await response.json());
        return {
          ...raw,
          productLines: (Array.isArray(raw.productLines)
            ? raw.productLines.map(lowerFirstKeys)
            : []) as unknown,
          guid,
          timestamp: raw.timeStamp ?? raw.timestamp,
        } as DineroInvoice;
      },
    );
  }

  /** Deletes a voucher that is not booked yet. */
  async deleteVoucher(guid: string, kind: DineroVoucherKind): Promise<void> {
    await this.fetchWithRetry(
      `${this.voucherUrl(kind)}/${guid}`,
      { method: "DELETE", headers: this.getHeaders() },
      async () => undefined,
    );
  }

  /**
   * Gives a contact another country and VAT number and keeps the rest. Dinero
   * writes a foreign VAT number without its country prefix.
   */
  async moveContactAbroad(
    contactGuid: string,
    to: { countryKey: string; vatNumber?: string },
  ): Promise<void> {
    const url = `${this.baseUrl}/${this.organizationId}/contacts/${contactGuid}`;
    const current = await this.fetchWithRetry(
      url,
      { headers: this.getHeaders() },
      async (response) => lowerFirstKeys(await response.json()),
    );
    const contact = Object.fromEntries(
      CONTACT_UPDATE_FIELDS.map((field) => [field, current[field]]),
    );
    await this.fetchWithRetry(
      url,
      {
        method: "PUT",
        headers: this.getHeaders(),
        body: JSON.stringify({
          ...contact,
          isPerson: current.isPerson === true,
          isMember: current.isMember === true,
          useCvr: false,
          countryKey: to.countryKey,
          vatNumber: to.vatNumber ?? current.vatNumber,
        }),
      },
      async () => undefined,
    );
  }

  /** The visible sales accounts with the VAT code and rate of each. */
  async getSalesAccountsWithVat(): Promise<DineroAccountVat[]> {
    const org = `${this.baseUrl}/${this.organizationId}`;
    const list = (url: string) =>
      this.fetchWithRetry(
        url,
        { headers: this.getHeaders() },
        async (response) => {
          const data = await response.json();
          return (Array.isArray(data) ? data : []).map(lowerFirstKeys);
        },
      );
    const [accounts, vatTypes] = await Promise.all([
      list(
        `${org}/accounts/entry?${new URLSearchParams({ fields: ACCOUNT_FIELDS })}`,
      ),
      list(`${org}/vatTypes`),
    ]);
    return accounts.flatMap((account) => {
      if (account.category !== "Turnover" || account.isHidden === true) {
        return [];
      }
      const code = String(account.vatCode ?? "");
      const vatCode = !code || code.toLowerCase() === "none" ? null : code;
      const type = vatTypes.find((t) => t.vatCode === vatCode);
      if (vatCode && typeof type?.vatRate !== "number") return [];
      const rate = vatCode ? Number(type?.vatRate) : 0;
      return [
        {
          accountNumber: Number(account.accountNumber),
          name: String(account.name ?? ""),
          vatCode,
          vatName: type ? String(type.name ?? "") : null,
          // Dinero answers 0.25 for 25 %; a whole percentage is read too.
          rate: Math.round((rate <= 1 ? rate * 100 : rate) * 100) / 100,
        },
      ];
    });
  }

  /**
   * Create a new contact in Dinero. Normalizes the response so callers can
   * rely on `contactGuid` regardless of Dinero's exact wire format — which
   * historically varies between `ContactGuid`, `contactGuid`, `Guid`, or a
   * bare GUID string.
   */
  async createContact(contact: DineroContact): Promise<DineroContact> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/contacts`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify(contact),
      },
      async (response) => {
        const raw: unknown = await response.json();
        let guid: string | undefined;
        if (typeof raw === "string" && raw.length > 0) {
          guid = raw.replace(/^"|"$/g, "");
        } else if (typeof raw === "object" && raw !== null) {
          const obj = raw as Record<string, unknown>;
          guid =
            (obj.contactGuid as string | undefined) ??
            (obj.ContactGuid as string | undefined) ??
            (obj.Guid as string | undefined) ??
            (obj.guid as string | undefined) ??
            (obj.Id as string | undefined) ??
            (obj.id as string | undefined);
        }

        this.logWrite("createContact", guid);

        return {
          ...contact,
          ...(typeof raw === "object" && raw !== null ? raw : {}),
          contactGuid: guid,
        };
      },
    );
  }

  /**
   * Update an existing contact in Dinero
   */
  async updateContact(
    contactGuid: string,
    contact: Partial<DineroContact>,
  ): Promise<DineroContact> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/contacts/${contactGuid}`,
      {
        method: "PUT",
        headers: this.getHeaders(),
        body: JSON.stringify(contact),
      },
      // The answer may be empty; the GUID is the one we updated.
      async () => ({ ...contact, contactGuid }) as DineroContact,
    );
  }

  /**
   * Get the organization's chart of accounts (all "entry" accounts).
   * Dinero endpoint: /accounts/entry (not /accounts — the latter always 404s).
   */
  async getAccounts(): Promise<DineroAccount[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/accounts/entry?${new URLSearchParams({ fields: ACCOUNT_FIELDS })}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = (await response.json()) as Array<Record<string, unknown>>;
        if (!Array.isArray(data)) return [];
        return data.map((a) => {
          const category = (a.Category ?? a.category) as
            | DineroAccount["category"]
            | undefined;
          // Derive legacy accountType from Category for back-compat callers.
          const accountType: DineroAccount["accountType"] =
            category === "Turnover"
              ? "income"
              : category === "Equity"
                ? "equity"
                : category === "Long Term Debt" ||
                    category === "Short Term Debt" ||
                    category === "Vat Due" ||
                    category === "Salary Due"
                  ? "liability"
                  : category === "Property" ||
                      category === "Turnover Assets" ||
                      category === "Financial Assets" ||
                      category === "Receivables" ||
                      category === "Liquid Assets" ||
                      category === "IntangibleProperty"
                    ? "asset"
                    : "expense";
          return {
            accountNumber: (a.AccountNumber ?? a.accountNumber) as number,
            name: (a.Name ?? a.name ?? "") as string,
            description: a.Description as string | undefined,
            accountType,
            category,
            categoryName: (a.CategoryName ?? a.categoryName) as
              | string
              | undefined,
            vatCode: (a.VatCode ?? a.vatCode) as string | undefined,
            isActive: !(a.IsHidden ?? a.isHidden ?? false),
            isHidden: (a.IsHidden ?? a.isHidden ?? false) as boolean,
            isDefaultSalesAccount: (a.IsDefaultSalesAccount ??
              a.isDefaultSalesAccount ??
              false) as boolean,
          };
        });
      },
    );
  }

  /**
   * Get accounts valid for invoice lines. Filters on Dinero's Category
   * field — only "Turnover" (omsætning) accounts are accepted by Dinero
   * as invoice voucher-line accounts. Hidden accounts are excluded.
   * The default sales account is sorted to the top.
   */
  async getIncomeAccounts(): Promise<DineroAccount[]> {
    const accounts = await this.getAccounts();
    return accounts
      .filter((a) => !a.isHidden && a.category === "Turnover")
      .sort((a, b) => {
        if (a.isDefaultSalesAccount && !b.isDefaultSalesAccount) return -1;
        if (!a.isDefaultSalesAccount && b.isDefaultSalesAccount) return 1;
        return a.accountNumber - b.accountNumber;
      });
  }

  /**
   * Get all products from the Dinero product catalog.
   */
  async getProducts(): Promise<DineroProduct[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/products?${new URLSearchParams({ page: "0", pageSize: "1000", fields: PRODUCT_FIELDS })}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = (await response.json()) as {
          Collection?: Array<Record<string, unknown>>;
          collection?: Array<Record<string, unknown>>;
        };
        const collection = data.Collection ?? data.collection ?? [];
        return collection.map((p) => ({
          productGuid: ((p.ProductGuid ?? p.productGuid) as string) || "",
          name: ((p.Name ?? p.name) as string) || "",
          productNumber:
            ((p.ProductNumber ?? p.productNumber) as string | null) ?? null,
          baseAmountValue:
            ((p.BaseAmountValue ?? p.baseAmountValue) as number) || 0,
          accountNumber:
            ((p.AccountNumber ?? p.accountNumber) as number | null) ?? null,
          unit: ((p.Unit ?? p.unit) as DineroLineUnit | null) ?? null,
          externalReference:
            ((p.ExternalReference ?? p.externalReference) as string | null) ??
            null,
          comment: ((p.Comment ?? p.comment) as string | null) ?? null,
        }));
      },
    );
  }

  /**
   * Create a new invoice in Dinero.
   * Dinero returns { Guid, TimeStamp } — we normalize to { guid, timestamp }
   * and merge back onto the input payload so callers can still see the
   * description/productLines they sent.
   */
  async createInvoice(
    invoice: DineroInvoice,
    kind: DineroVoucherKind = "invoice",
  ): Promise<DineroInvoice> {
    return this.fetchWithRetry(
      this.voucherUrl(kind),
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify(invoice),
      },
      async (response) => {
        const raw = (await response.json()) as Record<string, unknown>;
        this.logWrite("createInvoice", raw.Guid ?? raw.guid);
        return {
          ...invoice,
          guid: (raw.Guid ?? raw.guid) as string | undefined,
          timestamp: (raw.TimeStamp ?? raw.Timestamp ?? raw.timestamp) as
            | string
            | undefined,
        };
      },
    );
  }

  /**
   * Get all invoices from Dinero
   */
  async getInvoices(page = 0, pageSize = 100): Promise<DineroInvoice[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${this.organizationId}/invoices?page=${page}&pageSize=${pageSize}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.Collection ?? data.collection ?? [];
      },
    );
  }

  /**
   * Get invoice status (for syncing payment status). `Status` is only Draft or
   * Booked; payment is in `PaymentStatus`. A missing or unknown value is never
   * read as paid. The invoice has no remaining amount, so it is only looked up
   * for an invoice whose total Dinero rounded apart from ours, where the
   * difference can stay open.
   */
  async getInvoiceStatus(
    invoiceGuid: string,
    kind: DineroVoucherKind = "invoice",
    invoiced?: InvoicedAmount,
  ): Promise<
    {
      status: string;
      isPaid: boolean;
      isBooked: boolean;
      isDeletedDraft: boolean;
    } & ReadInvoice
  > {
    const invoice = await this.getVoucher(invoiceGuid, kind);
    const rounding =
      kind === "invoice" && invoiced && invoice.status === "Booked"
        ? bookedRounding(
            invoiced,
            invoice.totalInclVat,
            dineroRoundingLimit(countProductLines(invoice)),
          )
        : 0;
    return {
      status: invoice.status || "Draft",
      // An unknown status is not booked.
      isBooked: ["booked", "paid", "overpaid", "overdue"].includes(
        invoice.status?.toLowerCase() ?? "",
      ),
      isDeletedDraft: isDeletedDineroDraft(invoice),
      ...readDineroInvoice(invoice),
      isPaid:
        isPaidStatus(invoice) ||
        (rounding !== 0 &&
          isPaidButRounding(
            rounding,
            await this.getRemainingAmount(invoiceGuid),
          )),
    };
  }

  /** What is still to be paid; undefined when Dinero does not say. */
  private async getRemainingAmount(
    invoiceGuid: string,
  ): Promise<number | undefined> {
    try {
      return await this.fetchWithRetry(
        `${this.baseUrl.replace(/\/v1$/, "/v2")}/${this.organizationId}/invoices/${invoiceGuid}/payments`,
        { headers: this.getHeaders() },
        async (response) => {
          const { remainingAmount } = lowerFirstKeys(await response.json());
          return typeof remainingAmount === "number"
            ? remainingAmount
            : undefined;
        },
      );
    } catch (error) {
      // The invoice exists, so a 404 here says nothing about it.
      if (error instanceof IntegrationError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Book an invoice (finalize it). Dinero requires a Timestamp in the body
   * to detect concurrent modifications.
   */
  async bookInvoice(
    invoiceGuid: string,
    timestamp: string,
    kind: DineroVoucherKind = "invoice",
  ): Promise<DineroInvoice> {
    return this.fetchWithRetry(
      `${this.voucherUrl(kind)}/${invoiceGuid}/book`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify({ Timestamp: timestamp }),
      },
      async (response) => {
        const raw = (await response.json()) as Record<string, unknown>;
        return {
          guid: invoiceGuid,
          timestamp: (raw.TimeStamp ?? raw.Timestamp) as string | undefined,
          status: "Booked",
        } as DineroInvoice;
      },
    );
  }

  /**
   * Send invoice via email. Dinero requires ShouldAddTrustPilotEmailAsBcc
   * and uses Receiver / AddVoucherAsPdfAttachment field names.
   */
  async sendInvoice(
    invoiceGuid: string,
    email: string,
    subject?: string,
    message?: string,
    kind: DineroVoucherKind = "invoice",
  ): Promise<void> {
    await this.fetchWithRetry(
      `${this.voucherUrl(kind)}/${invoiceGuid}/email`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify({
          Receiver: email,
          Subject: subject || "Faktura",
          Message: message || undefined,
          AddVoucherAsPdfAttachment: true,
          ShouldAddTrustPilotEmailAsBcc: false,
        }),
      },
      async () => undefined,
    );
  }

  protected loginHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}` };
  }

  private getHeaders(): HeadersInit {
    return {
      ...this.loginHeaders(),
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }
}

/**
 * Helper function to convert TimeTrack client to Dinero contact format
 */
export function convertToDineroContact(client: {
  /** Our client id; sent as Dinero's external reference. */
  id?: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  postalCode?: string;
  cvrNumber?: string;
  /** Set for a client abroad; `vatNumber` is without the country prefix. */
  foreign?: { country: string; vatNumber: string | null } | null;
}): DineroContact {
  const vatNumber = client.foreign
    ? (client.foreign.vatNumber ?? undefined)
    : client.cvrNumber;
  return {
    externalReference: client.id,
    name: client.name,
    street: client.address,
    zipCode: client.postalCode,
    city: client.city,
    countryKey: client.foreign?.country ?? "DK",
    phone: client.phone,
    email: client.email,
    vatNumber,
    isPerson: !client.cvrNumber,
    isMember: false,
    useCvr: !client.foreign && Boolean(client.cvrNumber),
    paymentConditionType: "Netto",
    paymentConditionNumberOfDays: 14, // 14 days payment terms
  };
}
