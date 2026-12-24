/**
 * e-conomic API Integration
 * Documentation: https://restdocs.e-conomic.com/
 *
 * e-conomic uses a REST API with two tokens:
 * - App Secret Token: Identifies your application
 * - Agreement Grant Token: Identifies the customer's agreement
 */

import { createHash } from "node:crypto";
import { syncT } from "@/i18n/sync-text";
import type { ReadAmounts } from "@/lib/invoices/provider-check";
import { isEuVatFormat, normalizeVatNumber } from "@/lib/org/region";
import { BaseIntegration, fetchWithTimeout } from "./base";
import type { ProviderError } from "./provider-error";

export interface EconomicCustomer {
  customerNumber?: number;
  name: string;
  address?: string;
  zip?: string;
  city?: string;
  country?: string;
  email?: string;
  telephoneAndFaxNumber?: string;
  website?: string;
  corporateIdentificationNumber?: string; // CVR number
  vatNumber?: string;
  paymentTerms: {
    paymentTermsNumber: number;
  };
  vatZone: {
    vatZoneNumber: number;
  };
  currency: string;
  customerGroup: {
    customerGroupNumber: number;
  };
  /** The layout chosen on the customer, if any. */
  layout?: {
    layoutNumber: number;
  };
  balance?: number;
  contacts?: EconomicContact[];
}

export interface EconomicContact {
  contactNumber?: number;
  customerNumber?: number;
  name: string;
  email?: string;
  phone?: string;
  eInvoiceId?: string;
}

export interface EconomicInvoice {
  draftInvoiceNumber?: number;
  bookedInvoiceNumber?: number;
  currency: string;
  customer: {
    customerNumber: number;
  };
  date: string;
  dueDate?: string;
  paymentTerms: {
    paymentTermsNumber: number;
  };
  /** Required on a draft: whom the invoice is made out to. */
  recipient?: {
    name: string;
    address?: string;
    zip?: string;
    city?: string;
    country?: string;
    vatZone: {
      vatZoneNumber: number;
    };
  };
  layout?: {
    layoutNumber: number;
  };
  lines: EconomicInvoiceLine[];
  notes?: {
    heading?: string;
    textLine1?: string;
    textLine2?: string;
  };
  references?: {
    other?: string;
  };
  /** Base currency per 100 units; the day's rate when it is left out. */
  exchangeRate?: number;
  grossAmount?: number;
  netAmount?: number;
  vatAmount?: number;
  remainder?: number;
  remainderInBaseCurrency?: number;
  pdf?: {
    download: string;
  };
}

export interface EconomicInvoiceLine {
  lineNumber?: number;
  description: string;
  quantity: number;
  unitNetPrice: number;
  totalNetAmount?: number;
  product?: {
    productNumber: string;
  };
  unit?: {
    unitNumber: number;
    name?: string;
  };
  discountPercentage?: number;
}

/** The VAT a product gets in a VAT zone, from its group's sales account. */
export interface EconomicSalesVat {
  vatZoneNumber: number;
  zoneName: string;
  /** Null when the sales account has no VAT code. */
  vatCode: string | null;
  vatName: string | null;
  /** The product cannot be invoiced. */
  barred: boolean;
  rate: number;
}

export interface EconomicProduct {
  productNumber: string;
  name: string;
  description?: string;
  salesPrice?: number;
  costPrice?: number;
  barCode?: string;
  unit?: {
    unitNumber: number;
    name: string;
  };
  productGroup: {
    productGroupNumber: number;
  };
  /** A barred product cannot be invoiced. */
  barred?: boolean;
}

export interface EconomicLayout {
  layoutNumber: number;
  name: string;
}

export interface EconomicPaymentTerms {
  paymentTermsNumber: number;
  name: string;
  daysOfCredit: number;
  paymentTermsType: string;
}

export interface EconomicVatZone {
  vatZoneNumber: number;
  name: string;
}

export interface EconomicAccount {
  accountNumber: number;
  name: string;
  accountType: string;
  balance?: number;
  debitCredit: "debit" | "credit";
}

export class EconomicIntegration extends BaseIntegration {
  protected integrationName = "e-conomic";
  private appSecretToken: string;
  private agreementGrantToken: string;
  private baseUrl = "https://restapi.e-conomic.com";

  constructor(appSecretToken: string, agreementGrantToken: string) {
    super();
    if (!appSecretToken) {
      throw new Error(syncT("integrations.economic.secretRequired"));
    }
    if (!agreementGrantToken) {
      throw new Error(syncT("integrations.economic.grantRequired"));
    }
    this.appSecretToken = appSecretToken;
    this.agreementGrantToken = agreementGrantToken;
  }

  protected knownErrorText({ codes, texts }: ProviderError) {
    return codes.includes("E04041") ||
      texts.some((text) => /accounting year not found/i.test(text))
      ? syncT("integrations.economic.noAccountingYear")
      : undefined;
  }

  /**
   * Test connection to e-conomic API
   */
  async testConnection(): Promise<boolean> {
    try {
      const response = await fetchWithTimeout(`${this.baseUrl}/self`, {
        headers: this.getHeaders(),
      });

      return response.ok;
    } catch (error) {
      console.error("e-conomic connection test failed:", error);
      return false;
    }
  }

  async getAgreementInfo(): Promise<{
    agreementNumber: number;
    companyName: string;
    userName: string;
  }> {
    return this.fetchWithRetry(
      `${this.baseUrl}/self`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return {
          agreementNumber: data.agreementNumber,
          companyName: data.company?.name || data.application?.name || "Ukendt",
          userName: data.userName || "",
        };
      },
    );
  }

  // ===== CUSTOMERS =====

  /**
   * Get all customers from e-conomic
   */
  async getCustomers(
    pageSize = 1000,
    skipToken?: string,
  ): Promise<{ customers: EconomicCustomer[]; nextPage?: string }> {
    let url = `${this.baseUrl}/customers?pagesize=${pageSize}`;
    if (skipToken) {
      url += `&skippages=${skipToken}`;
    }

    return this.fetchWithRetry(
      url,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return {
          customers: data.collection || [],
          nextPage: data.pagination?.nextPage,
        };
      },
    );
  }

  /** All customers, page by page. */
  async getAllCustomers(): Promise<EconomicCustomer[]> {
    const pageSize = 1000;
    const all: EconomicCustomer[] = [];
    for (let page = 0; page < 50; page++) {
      const { customers } = await this.getCustomers(pageSize, String(page));
      all.push(...customers);
      if (customers.length < pageSize) break;
    }
    return all;
  }

  /**
   * Get a single customer by number
   */
  async getCustomer(customerNumber: number): Promise<EconomicCustomer> {
    return this.fetchWithRetry(
      `${this.baseUrl}/customers/${customerNumber}`,
      { headers: this.getHeaders() },
      async (response) => response.json(),
    );
  }

  /**
   * Find customer by CVR number
   */
  async findCustomerByCvr(cvrNumber: string): Promise<EconomicCustomer | null> {
    const digits = cvrNumber.replace(/\D/g, "");
    if (!digits) return null;
    // A foreign number keeps its country: "FI12345678" is not CVR 12345678.
    const normalized = normalizeVatNumber(cvrNumber);
    const foreign = isEuVatFormat(normalized) && !normalized.startsWith("DK");
    const forms = foreign ? [normalized] : [digits, `DK${digits}`];
    // Both fields are filterable, with or without the country code.
    const filter = ["corporateIdentificationNumber", "vatNumber"]
      .flatMap((field) => forms.map((form) => `${field}$eq:${form}`))
      .join("$or:");
    const customers = await this.fetchWithRetry(
      `${this.baseUrl}/customers?pagesize=10&filter=${encodeURIComponent(filter)}`,
      { headers: this.getHeaders() },
      async (response) =>
        ((await response.json()).collection ?? []) as EconomicCustomer[],
    );
    return (
      customers.find((c) =>
        [c.corporateIdentificationNumber, c.vatNumber].some((value) =>
          foreign
            ? normalizeVatNumber(value ?? "") === normalized
            : value?.replace(/\D/g, "") === digits,
        ),
      ) || null
    );
  }

  /**
   * Create a new customer in e-conomic
   */
  async createCustomer(
    customer: Partial<EconomicCustomer>,
  ): Promise<EconomicCustomer> {
    return this.fetchWithRetry(
      `${this.baseUrl}/customers`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify(customer),
      },
      async (response) => response.json(),
    );
  }

  /**
   * Update an existing customer in e-conomic
   */
  async updateCustomer(
    customerNumber: number,
    customer: Partial<EconomicCustomer>,
  ): Promise<EconomicCustomer> {
    return this.fetchWithRetry(
      `${this.baseUrl}/customers/${customerNumber}`,
      {
        method: "PUT",
        headers: this.getHeaders(),
        body: JSON.stringify(customer),
      },
      async (response) => response.json(),
    );
  }

  // ===== INVOICES =====

  /**
   * Create a draft invoice in e-conomic. The same invoice with the same
   * content gets the first answer again for an hour (e-conomic's idempotency
   * tokens) instead of a second draft. `removedDrafts` is how many drafts of
   * the invoice TimeTrack has deleted: without it the first answer would name
   * a draft that is gone.
   */
  async createDraftInvoice(
    invoiceId: string,
    invoice: Partial<EconomicInvoice>,
    removedDrafts = 0,
  ): Promise<EconomicInvoice> {
    const body = JSON.stringify(invoice);
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/drafts`,
      {
        method: "POST",
        headers: {
          ...this.getHeaders(),
          "Idempotency-Key": createHash("sha256")
            .update(
              `draft:${invoiceId}:${removedDrafts ? `${removedDrafts}:` : ""}${body}`,
            )
            .digest("hex"),
        },
        body,
      },
      async (response) => response.json(),
    );
  }

  /**
   * Get all draft invoices
   */
  async getDraftInvoices(pageSize = 1000): Promise<EconomicInvoice[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/drafts?pagesize=${pageSize}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  /**
   * Get a single draft invoice
   */
  async getDraftInvoice(draftInvoiceNumber: number): Promise<EconomicInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/drafts/${draftInvoiceNumber}`,
      { headers: this.getHeaders() },
      async (response) => response.json(),
    );
  }

  /** Drafts whose reference is exactly the given text */
  async findDraftInvoicesByReference(
    reference: string,
  ): Promise<EconomicInvoice[]> {
    return this.findByReference("drafts", reference);
  }

  async deleteDraftInvoice(draftInvoiceNumber: number): Promise<void> {
    await this.fetchWithRetry(
      `${this.baseUrl}/invoices/drafts/${draftInvoiceNumber}`,
      { method: "DELETE", headers: this.getHeaders() },
      async () => undefined,
    );
  }

  /**
   * Book a draft invoice (finalize it), at most once per draft
   */
  async bookDraftInvoice(
    invoiceId: string,
    draftInvoiceNumber: number,
  ): Promise<EconomicInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/booked`,
      {
        method: "POST",
        headers: {
          ...this.getHeaders(),
          "Idempotency-Key": createHash("sha256")
            .update(`book:${invoiceId}:${draftInvoiceNumber}`)
            .digest("hex"),
        },
        body: JSON.stringify({
          draftInvoice: {
            draftInvoiceNumber,
          },
        }),
      },
      async (response) => response.json(),
    );
  }

  /**
   * Get all booked invoices
   */
  async getBookedInvoices(pageSize = 1000): Promise<EconomicInvoice[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/booked?pagesize=${pageSize}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  /**
   * Get a single booked invoice
   */
  async getBookedInvoice(
    bookedInvoiceNumber: number,
  ): Promise<EconomicInvoice> {
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/booked/${bookedInvoiceNumber}`,
      { headers: this.getHeaders() },
      async (response) => response.json(),
    );
  }

  /**
   * Booked invoices whose reference is exactly the given text
   */
  async findBookedInvoicesByReference(
    reference: string,
  ): Promise<EconomicInvoice[]> {
    return this.findByReference("booked", reference);
  }

  private async findByReference(
    list: "drafts" | "booked",
    reference: string,
  ): Promise<EconomicInvoice[]> {
    // e-conomic's filter syntax escapes its special characters with "$"
    const value = reference.replace(/[$()*,[\]]/g, "$$$&");
    const filter = encodeURIComponent(`references.other$eq:${value}`);
    return this.fetchWithRetry(
      `${this.baseUrl}/invoices/${list}?pagesize=20&filter=${filter}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  /**
   * Get PDF download link for a booked invoice
   */
  async getInvoicePdf(bookedInvoiceNumber: number): Promise<string | null> {
    const invoice = await this.getBookedInvoice(bookedInvoiceNumber);
    return invoice.pdf?.download || null;
  }

  /**
   * Send invoice via email
   * Note: e-conomic doesn't have a direct email send API,
   * so this downloads the PDF for manual sending
   */
  async getInvoiceForEmail(bookedInvoiceNumber: number): Promise<{
    pdfUrl: string | null;
    customerEmail: string | null;
  }> {
    const invoice = await this.getBookedInvoice(bookedInvoiceNumber);
    const customer = await this.getCustomer(invoice.customer.customerNumber);
    return {
      pdfUrl: invoice.pdf?.download || null,
      customerEmail: customer.email || null,
    };
  }

  // ===== LAYOUTS =====

  /**
   * Get available invoice layouts
   */
  async getLayouts(): Promise<EconomicLayout[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/layouts`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  // ===== PAYMENT TERMS =====

  /**
   * Get available payment terms
   */
  async getPaymentTerms(): Promise<EconomicPaymentTerms[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/payment-terms`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  // ===== VAT ZONES =====

  /**
   * Get available VAT zones
   */
  async getVatZones(): Promise<EconomicVatZone[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/vat-zones`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  /**
   * The VAT a product gets in each VAT zone. e-conomic takes it from the
   * sales account of the product's group, never from the invoice.
   */
  async getProductVat(productNumber: string): Promise<EconomicSalesVat[]> {
    const get = <T>(path: string) =>
      this.fetchWithRetry(
        `${this.baseUrl}${path}`,
        { headers: this.getHeaders() },
        async (response) => (await response.json()) as T,
      );
    const product = await this.getProduct(productNumber);
    const [sales, vat] = await Promise.all([
      get<{
        collection?: {
          salesAccount?: { vatAccount?: { vatCode?: string } };
          vatZone?: { vatZoneNumber: number; name?: string };
        }[];
      }>(
        `/product-groups/${product.productGroup.productGroupNumber}/sales-accounts?pagesize=1000`,
      ),
      get<{
        collection?: {
          vatCode: string;
          name?: string;
          ratePercentage?: number;
        }[];
      }>("/vat-accounts?pagesize=1000"),
    ]);
    return (sales.collection ?? []).flatMap(({ salesAccount, vatZone }) => {
      if (!salesAccount || !vatZone) return [];
      const vatCode = salesAccount.vatAccount?.vatCode ?? null;
      const account = vat.collection?.find((v) => v.vatCode === vatCode);
      // A code that cannot be looked up has an unknown rate.
      if (vatCode && account?.ratePercentage === undefined) return [];
      return [
        {
          vatZoneNumber: vatZone.vatZoneNumber,
          zoneName: vatZone.name ?? String(vatZone.vatZoneNumber),
          vatCode,
          vatName: account?.name ?? null,
          barred: product.barred === true,
          rate: account?.ratePercentage ?? 0,
        },
      ];
    });
  }

  // ===== ACCOUNTS =====

  /**
   * Get all accounts (for account mapping)
   */
  async getAccounts(): Promise<EconomicAccount[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/accounts`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  /**
   * Get revenue accounts only
   */
  async getRevenueAccounts(): Promise<EconomicAccount[]> {
    const accounts = await this.getAccounts();
    // Revenue accounts typically have debitCredit: credit
    return accounts.filter((a) => a.debitCredit === "credit");
  }

  // ===== PRODUCTS =====

  async getProduct(productNumber: string): Promise<EconomicProduct> {
    return this.fetchWithRetry(
      `${this.baseUrl}/products/${encodeURIComponent(productNumber)}`,
      { headers: this.getHeaders() },
      async (response) => (await response.json()) as EconomicProduct,
    );
  }

  /**
   * Get all products
   */
  async getProducts(pageSize = 1000): Promise<EconomicProduct[]> {
    return this.fetchWithRetry(
      `${this.baseUrl}/products?pagesize=${pageSize}`,
      { headers: this.getHeaders() },
      async (response) => {
        const data = await response.json();
        return data.collection || [];
      },
    );
  }

  /**
   * Create a product (for time tracking services)
   */
  async createProduct(
    product: Partial<EconomicProduct>,
  ): Promise<EconomicProduct> {
    return this.fetchWithRetry(
      `${this.baseUrl}/products`,
      {
        method: "POST",
        headers: this.getHeaders(),
        body: JSON.stringify(product),
      },
      async (response) => response.json(),
    );
  }

  private getHeaders(): Record<string, string> {
    return {
      "X-AppSecretToken": this.appSecretToken,
      "X-AgreementGrantToken": this.agreementGrantToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }
}

export const economicAmounts = (invoice: EconomicInvoice): ReadAmounts => ({
  net: invoice.netAmount,
  vat: invoice.vatAmount,
  total: invoice.grossAmount,
  currency: invoice.currency,
});

/**
 * Helper function to convert TimeTrack client to e-conomic customer format
 * Note: Requires customerGroup and paymentTerms to be set
 */
export function convertToEconomicCustomer(
  client: {
    name: string;
    email?: string;
    phone?: string;
    address?: string;
    city?: string;
    postalCode?: string;
    cvrNumber?: string;
  },
  options: {
    customerGroupNumber: number;
    paymentTermsNumber: number;
    vatZoneNumber?: number;
    currency?: string;
    /** The client's country as written on the client; Denmark by default. */
    country?: string;
  },
): Partial<EconomicCustomer> {
  return {
    name: client.name,
    address: client.address,
    zip: client.postalCode,
    city: client.city,
    country: options.country || "Danmark",
    email: client.email,
    telephoneAndFaxNumber: client.phone,
    corporateIdentificationNumber: client.cvrNumber,
    vatNumber: client.cvrNumber,
    currency: options.currency || "DKK",
    customerGroup: {
      customerGroupNumber: options.customerGroupNumber,
    },
    paymentTerms: {
      paymentTermsNumber: options.paymentTermsNumber,
    },
    vatZone: {
      vatZoneNumber: options.vatZoneNumber || 1, // 1 is typically "Domestic"
    },
  };
}
