/**
 * Billy's Billing API Integration
 * Documentation: https://www.billy.dk/api
 */

import { syncT } from "@/i18n/sync-text";
import { billyInvoiceIsPaid } from "@/lib/integrations/billy-match";
import {
  bookedRounding,
  type InvoicedAmount,
  isPaidButRounding,
  type ReadAmounts,
  readDueDate,
} from "@/lib/invoices/provider-check";
import {
  BaseIntegration,
  type ConnectionResult,
  fetchWithTimeout,
  responseFields,
} from "./base";

/** The largest page Billy gives. */
const LIST_PAGE_SIZE = 1000;
const MAX_LIST_PAGES = 50;

interface InvoiceListPage {
  invoices?: BillyInvoice[];
  meta?: { paging?: { pageCount?: number } };
}

export interface BillyContactPerson {
  id?: string;
  name?: string;
  email?: string;
  isPrimary?: boolean;
  // Note: phone is NOT a valid field on contactPerson in Billy API
}

export interface BillyContact {
  id: string;
  name: string;
  type: "company" | "person";
  registrationNo?: string; // CVR number for Danish companies
  countryId: string;
  street?: string;
  cityText?: string;
  zipcodeText?: string;
  phone?: string;
  // Note: email is NOT a valid field on contact - use contactPersons instead
  contactPersons?: BillyContactPerson[];
  isCustomer: boolean;
  isSupplier: boolean;
  isArchived?: boolean;
}

export interface BillyInvoice {
  id?: string;
  invoiceNo?: number;
  contactId: string;
  /**
   * The documentation names the two types but not how "credit note" is
   * spelled, so the type is read back after creating (invoices/provider-export).
   */
  type: "invoice" | "creditNote";
  /** The invoice a credit note credits. */
  creditedInvoiceId?: string;
  /** Whether unit prices include VAT; the organization's default if unset. */
  taxMode?: "incl" | "excl";
  /** Base currency per unit; the day's rate when it is left out. */
  exchangeRate?: number;
  /** Read only: the VAT Billy calculated. */
  tax?: number;
  state: "draft" | "approved" | "sent" | "paid" | "voided";
  currencyId?: string; // Billy uses currencyId, not currency (e.g., "DKK")
  entryDate: string;
  paymentDate?: string;
  dueDate?: string; // Writable — the invoice's due date (entryDate + payment term days)
  lines: BillyInvoiceLine[];
  sentState?: "sent" | "notSent";
  grossAmount?: number;
  netAmount?: number;
  /** Nettobeløb — det Billy kalder `amount` i API-svaret */
  amount?: number;
  balance?: number;
  /** Billy's egen betalingsmarkering — kilden til sandhed for "betalt" */
  isPaid?: boolean;
  contactMessage?: string; // Extra message shown on the invoice
}

export interface BillyInvoiceLine {
  productId: string; // Required by Billy API
  description?: string;
  quantity: number;
  unitPrice: number;
  /** The line's place on the invoice; without it Billy orders them freely. */
  priority?: number;
  // Note: Billy does NOT accept taxRate directly on lines
  // Tax is handled via organization settings or product settings
  discount?: number;
  /** Read only: the VAT rate Billy chose from the product and the contact. */
  taxRateId?: string;
}

export interface BillyVatContact {
  countryId: string;
  type: "company" | "person";
}

/** A product with the VAT rate it gets for one kind of contact. */
export interface BillyProductVat {
  id: string;
  name: string;
  taxRateId: string;
  taxRateName: string;
  /** Percent. */
  rate: number;
}

interface BillyTaxRule {
  countryId?: string | null;
  stateId?: string | null;
  countryGroupId?: string | null;
  contactType?: string | null;
  taxRateId?: string | null;
  priority?: number | null;
}

export interface BillyProduct {
  id: string;
  name: string;
  description?: string;
  productNo?: string;
  salesPrice?: number;
  isArchived?: boolean;
  salesTaxRulesetId?: string | null;
}

export interface BillyAccount {
  id: string;
  accountNo: number;
  name: string;
  description?: string;
  groupId: string;
  nature: "debit" | "credit";
  isBankAccount: boolean;
  isPaymentEnabled: boolean;
}

export interface BillyOrganization {
  id: string;
  name: string;
  street?: string;
  cityText?: string;
  zipcodeText?: string;
  countryId: string;
  registrationNo?: string;
  phone?: string;
  email?: string;
}

export class BillyIntegration extends BaseIntegration {
  protected integrationName = "Billy";
  private apiKey: string;
  private baseUrl = "https://api.billysbilling.com/v2";

  constructor(apiKey: string) {
    super();
    if (!apiKey) {
      throw new Error(syncT("integrations.billy.keyRequired"));
    }
    this.apiKey = apiKey;
  }

  /**
   * Test connection to Billy API
   */
  async testConnection(): Promise<ConnectionResult> {
    return this.probe(() =>
      fetchWithTimeout(`${this.baseUrl}/organization`, {
        headers: this.getHeaders(),
      }),
    );
  }

  /**
   * Get organization info
   */
  async getOrganization(): Promise<BillyOrganization> {
    return this.fetchWithRetry(
      `${this.baseUrl}/organization`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.organization;
      },
    );
  }

  /**
   * Makes a harmless call unless one has succeeded, so that a refused login is
   * found before a write whose result must be certain.
   */
  async ensureLogin(): Promise<void> {
    if (!this.hasAnswered) await this.getOrganization();
  }

  /**
   * Get all contacts (customers) from Billy
   */
  async getContacts(): Promise<BillyContact[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/contacts?isCustomer=true`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.contacts || [];
      },
    );
  }

  /**
   * Get a single contact by ID
   */
  async getContact(contactId: string): Promise<BillyContact> {
    return this.fetchWithRetry(
      `${this.baseUrl}/contacts/${contactId}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.contact;
      },
    );
  }

  /**
   * Find contact by CVR number
   */
  async findContactByCvr(cvrNumber: string): Promise<BillyContact | null> {
    const contacts = await this.getContacts();
    // Arkiverede kontakter springes over: en dublet med samme CVR må ikke
    // få klienten koblet (og opdateret) i stedet for den aktive kontakt.
    return (
      contacts.find((c) => c.registrationNo === cvrNumber && !c.isArchived) ||
      null
    );
  }

  /**
   * Create a new contact in Billy
   */
  async createContact(contact: Partial<BillyContact>): Promise<BillyContact> {
    return this.fetchWithRetry(
      `${this.baseUrl}/contacts`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify({ contact }),
      },
      async (response) => {
        const data = await response.json();
        // Billy returns contacts array for POST, not a single contact
        const createdContact = data.contact || data.contacts?.[0];
        this.logWrite("createContact", createdContact?.id);
        if (!createdContact) {
          throw new Error(
            `Billy createContact returned unexpected format: ${responseFields(data)}`,
          );
        }
        return createdContact;
      },
    );
  }

  /**
   * Update an existing contact in Billy
   */
  async updateContact(
    contactId: string,
    contact: Partial<BillyContact>,
  ): Promise<BillyContact> {
    return this.fetchWithRetry(
      `${this.baseUrl}/contacts/${contactId}`,
      {
        method: "PUT",
        headers: this.getHeaders(),
        body: JSON.stringify({ contact }),
      },
      async (response) => {
        const data = await response.json();
        const updatedContact = data.contact || data.contacts?.[0];
        this.logWrite("updateContact", updatedContact?.id);
        if (!updatedContact?.id) {
          throw new Error(
            `Billy updateContact returned unexpected format: ${responseFields(data)}`,
          );
        }
        return updatedContact;
      },
    );
  }

  /**
   * Get all accounts (for account mapping)
   */
  async getAccounts(): Promise<BillyAccount[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/accounts`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.accounts || [];
      },
    );
  }

  /**
   * Get revenue accounts only (for invoice line mapping)
   */
  async getRevenueAccounts(): Promise<BillyAccount[]> {
    const accounts = await this.getAccounts();
    // Revenue accounts typically have nature: credit and are not bank accounts
    return accounts.filter((a) => a.nature === "credit" && !a.isBankAccount);
  }

  /**
   * Get all products from Billy
   */
  async getProducts(): Promise<BillyProduct[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/products`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.products || [];
      },
    );
  }

  private async getList<T>(path: string, key: string): Promise<T[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/${path}`,
      { headers: this.getHeaders() },
      async (response) => (await response.json())[key] ?? [],
    );
  }

  /**
   * Reads what is needed to say which VAT rate Billy gives each active product
   * for a contact; the returned function answers it for any contact. The rate
   * comes from the product's tax ruleset: the first rule by priority that
   * fits the contact's country and type, else the ruleset's fallback rate. A
   * product whose rate cannot be read this way is left out.
   */
  async loadProductVat(): Promise<
    (contact: BillyVatContact) => BillyProductVat[]
  > {
    const [products, rulesets, taxRates, countryGroups] = await Promise.all([
      this.getProducts(),
      this.getList<{
        id: string;
        fallbackTaxRateId?: string | null;
        rules?: BillyTaxRule[];
      }>(
        "salesTaxRulesets?include=salesTaxRuleset.rules:embed",
        "salesTaxRulesets",
      ),
      this.getList<{ id: string; name: string; rate: number }>(
        "taxRates",
        "taxRates",
      ),
      // Documented as text, but answered as a list.
      this.getList<{
        id: string;
        memberCountryIds?: string | string[] | null;
      }>("countryGroups", "countryGroups"),
    ]);
    return (contact) => {
      const inGroup = (groupId: string) => {
        const members =
          countryGroups.find((g) => g.id === groupId)?.memberCountryIds ?? [];
        return (
          Array.isArray(members) ? members : members.split(/[^A-Za-z]+/)
        ).includes(contact.countryId);
      };
      const fits = (rule: BillyTaxRule) =>
        !rule.stateId &&
        (!rule.contactType || rule.contactType === contact.type) &&
        (!rule.countryId || rule.countryId === contact.countryId) &&
        (!rule.countryGroupId || inGroup(rule.countryGroupId));
      return products.flatMap((product) => {
        const ruleset = rulesets.find(
          (r) => r.id === product.salesTaxRulesetId,
        );
        if (product.isArchived || !ruleset) return [];
        const rule = [...(ruleset.rules ?? [])]
          .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
          .find(fits);
        const id = rule ? rule.taxRateId : ruleset.fallbackTaxRateId;
        const taxRate = taxRates.find((t) => t.id === id);
        if (!taxRate) return [];
        return [
          {
            id: product.id,
            name: product.name,
            taxRateId: taxRate.id,
            taxRateName: taxRate.name,
            rate: Math.round(taxRate.rate * 10_000) / 100,
          },
        ];
      });
    };
  }

  /**
   * Create a product in Billy
   */
  async createProduct(product: Partial<BillyProduct>): Promise<BillyProduct> {
    return this.fetchWithRetry(
      `${this.baseUrl}/products`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify({ product }),
      },
      async (response) => {
        const data = await response.json();
        const createdProduct = data.product || data.products?.[0];
        this.logWrite("createProduct", createdProduct?.id);
        if (!createdProduct) {
          throw new Error(
            `Billy createProduct returned unexpected format: ${responseFields(data)}`,
          );
        }
        return createdProduct;
      },
    );
  }

  /**
   * Get or create a default "Consulting" product for time entries
   */
  async getOrCreateDefaultProduct(): Promise<BillyProduct> {
    const products = await this.getProducts();

    // Look for an existing "TimeTrack" or "Konsulent" product
    const existingProduct = products.find(
      (p) =>
        !p.isArchived &&
        (p.name.toLowerCase().includes("timetrack") ||
          p.name.toLowerCase().includes("konsulent") ||
          p.name.toLowerCase().includes("consulting")),
    );

    if (existingProduct) {
      console.log("[Billy] Found existing product:", existingProduct.name);
      return existingProduct;
    }

    // Create a default product
    console.log("[Billy] Creating default TimeTrack product...");
    return this.createProduct({
      name: "TimeTrack Konsulentarbejde",
      description: syncT("integrations.billy.productDescription"),
    });
  }

  /**
   * Create a new invoice in Billy
   */
  async createInvoice(invoice: Partial<BillyInvoice>): Promise<BillyInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify({ invoice }),
      },
      async (response) => {
        const data = await response.json();
        // Billy may return invoices array or invoice object
        const createdInvoice = data.invoice || data.invoices?.[0];
        this.logWrite("createInvoice", createdInvoice?.id);
        if (!createdInvoice) {
          throw new Error(
            `Billy createInvoice returned unexpected format: ${responseFields(data)}`,
          );
        }
        return createdInvoice;
      },
    );
  }

  /**
   * Get all invoices from Billy
   */
  async getInvoices(
    opts: {
      minEntryDate?: string;
      maxEntryDate?: string;
      contactId?: string;
      state?: BillyInvoice["state"];
      pageSize?: number;
    } = {},
  ): Promise<BillyInvoice[]> {
    // Nyeste først, så en match på dato+beløb rammer indenfor første side
    const params = new URLSearchParams({
      sortProperty: "entryDate",
      sortDirection: "DESC",
      pageSize: String(opts.pageSize ?? 200),
    });
    for (const key of [
      "minEntryDate",
      "maxEntryDate",
      "contactId",
      "state",
    ] as const) {
      const value = opts[key];
      if (value) params.set(key, value);
    }
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices?${params}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.invoices || [];
      },
    );
  }

  /**
   * The ids of every invoice in the company. Throws unless Billy answered with
   * a complete list, so an id that is missing is proof that Billy has no such
   * invoice; the documentation does not say what its own 404 looks like.
   */
  async getAllInvoiceIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const { invoices, meta } = await this.fetchWithRetry(
        `${this.baseUrl}/invoices?page=${page}&pageSize=${LIST_PAGE_SIZE}`,
        { headers: this.getHeaders() },
        async (response): Promise<InvoiceListPage> =>
          (await response.json()) ?? {},
      );
      if (!Array.isArray(invoices)) break;
      for (const { id } of invoices) if (id) ids.add(id);
      const pageCount = meta?.paging?.pageCount;
      const isLast =
        pageCount === undefined
          ? invoices.length < LIST_PAGE_SIZE
          : page >= pageCount;
      if (isLast) return ids;
    }
    throw new Error("Billy did not answer with a complete list of invoices");
  }

  /**
   * Get a single invoice by ID
   */
  async getInvoice(invoiceId: string): Promise<BillyInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/${invoiceId}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.invoice;
      },
    );
  }

  /** An invoice or credit note with its lines, to check a new draft. */
  async getInvoiceWithLines(invoiceId: string): Promise<BillyInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/${invoiceId}?include=invoice.lines:embed`,
      { headers: this.getHeaders() },
      async (response) => (await response.json()).invoice,
    );
  }

  async deleteInvoice(invoiceId: string): Promise<void> {
    await this.fetchWithRetry(
      `${this.baseUrl}/invoices/${invoiceId}`,
      { method: "DELETE", headers: this.getHeaders() },
      async () => undefined,
    );
  }

  /**
   * Get invoice status (for syncing payment status)
   */
  async getInvoiceStatus(
    invoiceId: string,
    /** Our invoice, so one booked 0.01 off is paid when its total is. */
    invoiced?: InvoicedAmount,
  ): Promise<{
    state: string;
    balance: number;
    isPaid: boolean;
    isBooked: boolean;
    dueDate?: string;
    amounts: ReadAmounts;
  }> {
    const invoice = await this.getInvoice(invoiceId);
    // Billy har ingen "paid"-state (kun draft/approved/voided); betaling
    // står i `isPaid`. `balance || 0` læste et manglende felt som betalt.
    return {
      state: invoice.state,
      balance: invoice.balance ?? 0,
      // Neither a draft nor voided; an unknown state is not booked.
      isBooked: ["approved", "sent", "paid"].includes(invoice.state),
      dueDate: readDueDate(invoice.dueDate),
      amounts: billyAmounts(invoice),
      isPaid:
        billyInvoiceIsPaid(invoice) ||
        (!!invoiced &&
          invoice.state === "approved" &&
          isPaidButRounding(
            bookedRounding(
              invoiced,
              (invoice.amount ?? Number.NaN) + (invoice.tax ?? Number.NaN),
            ),
            invoice.balance,
          )),
    };
  }

  /**
   * Approve invoice (required before sending)
   * Billy API uses PUT to update invoice state, not a separate /approve endpoint
   */
  async approveInvoice(invoiceId: string): Promise<BillyInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/${invoiceId}`,
      {
        method: "PUT",
        headers: this.getHeaders(),
        body: JSON.stringify({
          invoice: {
            state: "approved",
          },
        }),
      },
      async (response) => {
        const data = await response.json();
        const approvedInvoice = data.invoice || data.invoices?.[0];
        this.logWrite("approveInvoice", approvedInvoice?.id);
        if (!approvedInvoice) {
          throw new Error(
            `Billy approveInvoice returned unexpected format: ${responseFields(data)}`,
          );
        }
        return approvedInvoice;
      },
    );
  }

  /**
   * The contact person of a contact with the given email, if any. Billy only
   * mails invoices to contact persons.
   */
  async findContactPersonByEmail(
    contactId: string,
    email: string,
  ): Promise<BillyContactPerson | null> {
    const persons = await this.fetchWithRetry(
      `${this.baseUrl}/contactPersons?${new URLSearchParams({ contactId })}`,
      { headers: this.getHeaders() },
      async (response): Promise<BillyContactPerson[]> => {
        const data = await response.json();
        return data.contactPersons || [];
      },
    );
    const wanted = email.trim().toLowerCase();
    return (
      persons.find(
        (p) => p.id && wanted && p.email?.trim().toLowerCase() === wanted,
      ) ?? null
    );
  }

  /**
   * Send an approved invoice by email to one of its contact's persons
   */
  async sendInvoice(
    invoiceId: string,
    email: { contactPersonId: string; subject: string; body: string },
  ): Promise<void> {
    await this.fetchWithRetry(
      `${this.baseUrl}/invoices/${invoiceId}/emails`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify({
          email: {
            contactPersonId: email.contactPersonId,
            emailSubject: email.subject,
            emailBody: email.body,
          },
        }),
      },
      async () => undefined,
    );
  }

  private getHeaders(): HeadersInit {
    return {
      "X-Access-Token": this.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }
}

export const billyAmounts = (invoice: BillyInvoice): ReadAmounts => ({
  net: invoice.amount,
  vat: invoice.tax,
  total:
    invoice.amount === undefined || invoice.tax === undefined
      ? undefined
      : invoice.amount + invoice.tax,
  currency: invoice.currencyId,
});

/**
 * Helper function to convert TimeTrack client to Billy contact format
 */
export function convertToBillyContact(client: {
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  postalCode?: string;
  cvrNumber?: string;
  /** ISO code; Denmark by default. */
  countryId?: string;
}): Partial<BillyContact> {
  const contact: Partial<BillyContact> = {
    name: client.name,
    type: client.cvrNumber ? "company" : "person",
    registrationNo: client.cvrNumber || undefined,
    countryId: client.countryId ?? "DK",
    street: client.address || undefined,
    cityText: client.city || undefined,
    zipcodeText: client.postalCode || undefined,
    phone: client.phone || undefined,
    isCustomer: true,
    isSupplier: false,
  };

  // Add contact person with email if email is provided
  // Note: Billy API does not accept phone on contactPerson, only on contact
  if (client.email) {
    contact.contactPersons = [
      {
        name: client.name,
        email: client.email,
        isPrimary: true,
      },
    ];
  }

  return contact;
}
