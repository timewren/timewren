/**
 * Billy, Dinero and e-conomic as their documentation describes them and as
 * they answered in the test companies on 23 and 24 December 2026
 * (docs/integrations/accounting-vat.md): each keeps its invoices, adds VAT
 * from its own settings, and answers a read with the amounts it calculated.
 * `requests` records every call. Never contacts the network.
 */

import { addDaysToDateStr } from "@/lib/time/copenhagen";

export type Row = Record<string, unknown>;

export interface FakeRequest {
  provider: "billy" | "dinero" | "economic";
  method: string;
  path: string;
  query: string;
  headers: Headers;
  body: Row;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const notFound = () => json({ message: "Not found" }, 404);
/** Code 40 is documented by Dinero; without it a 404 is read as an outage. */
const dineroNotFound = () => json({ code: 40, message: "Not found" }, 404);
/** An unknown invoice or credit note is not a 404 in Dinero, as a contact is. */
const dineroNoVoucher = () =>
  json({ code: 63, message: "Invalid InvoiceGuid, no results found." }, 400);
const round = (n: number) =>
  Math.sign(n) * (Math.round(Math.abs(n) * 100) / 100);
const upperKeys = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k.charAt(0).toUpperCase() + k.slice(1),
      v,
    ]),
  );

/** Ids are unique across tests: the database is shared. */
const uniquePrefix = () => Math.random().toString(36).slice(2, 10);

export class AccountingFakes {
  requests: FakeRequest[] = [];
  /** Runs before the answer; return a Response (or throw) to replace it. */
  intercept?: (
    request: FakeRequest,
    answer: () => Response,
  ) => Response | undefined | Promise<Response | undefined>;

  /** Kroner added to the VAT of new documents: the system rounds otherwise. */
  vatOffset = 0;
  /** Dinero: what is still open, per invoice guid. */
  dineroRemaining = new Map<string, number>();

  prefix = uniquePrefix();
  private sequence = 0;
  private numbers = Math.floor(Math.random() * 1_000_000) * 100;

  billy = {
    contacts: [] as Row[],
    invoices: [] as Row[],
    taxRates: [
      { id: "tax-25", name: "Salgsmoms 25 %", rate: 0.25 },
      { id: "tax-eu-service", name: "EU ydelser", rate: 0 },
      { id: "tax-eu-goods", name: "EU varer", rate: 0 },
      { id: "tax-world", name: "Verden", rate: 0 },
      { id: "tax-domestic-rc", name: "Dansk omvendt", rate: 0 },
      { id: "tax-12", name: "Særlig sats", rate: 0.12 },
      { id: "tax-none", name: "Momsfri", rate: 0 },
    ] as Row[],
    countryGroups: [
      { id: "eu", name: "EU", memberCountryIds: ["DE", "SE", "FR"] },
    ] as Row[],
    rulesets: [
      {
        id: "services",
        name: "Salg af ydelser",
        fallbackTaxRateId: "tax-world",
        rules: [
          { countryId: "DK", taxRateId: "tax-25", priority: 1 },
          { countryGroupId: "eu", taxRateId: "tax-eu-service", priority: 2 },
        ],
      },
      {
        id: "goods",
        name: "Salg af varer",
        fallbackTaxRateId: "tax-world",
        rules: [
          { countryId: "DK", taxRateId: "tax-25", priority: 1 },
          { countryGroupId: "eu", taxRateId: "tax-eu-goods", priority: 2 },
        ],
      },
      {
        id: "rc",
        name: "Omvendt",
        fallbackTaxRateId: "tax-domestic-rc",
        rules: [],
      },
      { id: "twelve", name: "12 %", fallbackTaxRateId: "tax-12", rules: [] },
      {
        id: "none",
        name: "Uden moms",
        fallbackTaxRateId: "tax-none",
        rules: [],
      },
    ] as Row[],
    products: [
      { id: "service", name: "Konsulent", salesTaxRulesetId: "services" },
      { id: "card", name: "Klippekort", salesTaxRulesetId: "services" },
      { id: "goods", name: "Varer", salesTaxRulesetId: "goods" },
      { id: "rc", name: "Omvendt", salesTaxRulesetId: "rc" },
      { id: "twelve", name: "Kunst", salesTaxRulesetId: "twelve" },
      { id: "none", name: "Momsfri", salesTaxRulesetId: "none" },
    ] as Row[],
  };

  dinero = {
    contacts: [] as Row[],
    invoices: [] as Row[],
    /**
     * Deleted drafts can still be read, with `DeletedAt`. Whether the list has
     * them is not known, so it does here: the export must cope with both.
     */
    deletedInvoices: [] as Row[],
    creditNotes: [] as Row[],
    /** Answered like a deleted invoice draft; not in the list here. */
    deletedCreditNotes: [] as Row[],
    /** The companies the login reaches. */
    organizations: [123],
    vatTypes: [
      { VatCode: "U25", Name: "Dansk salgsmoms", VatRate: 0.25 },
      { VatCode: "UEUY", Name: "Ydelsessalg EU", VatRate: 0 },
      { VatCode: "UEUV", Name: "Varesalg EU", VatRate: 0 },
      { VatCode: "UVY", Name: "Ydelser til verden", VatRate: 0 },
      { VatCode: "UVV", Name: "Varer til verden", VatRate: 0 },
      { VatCode: "OBPS", Name: "Omvendt betalingspligt", VatRate: 0 },
      { VatCode: "KUNS", Name: "Kunstnermoms", VatRate: 0.05 },
      { VatCode: "U12", Name: "Særlig sats", VatRate: 0.12 },
    ] as Row[],
    accounts: [
      {
        AccountNumber: 1000,
        Name: "Salg m/moms",
        VatCode: "U25",
        IsDefaultSalesAccount: true,
      },
      { AccountNumber: 1100, Name: "EU varer", VatCode: "UEUV" },
      { AccountNumber: 1200, Name: "EU ydelser", VatCode: "UEUY" },
      { AccountNumber: 1255, Name: "Udland varer", VatCode: "UVV" },
      { AccountNumber: 1260, Name: "Udland ydelser", VatCode: "UVY" },
      { AccountNumber: 1300, Name: "Omvendt", VatCode: "OBPS" },
      { AccountNumber: 1400, Name: "Momsfrit salg", VatCode: "none" },
      { AccountNumber: 1450, Name: "Andet momsfrit", VatCode: "none" },
      { AccountNumber: 1500, Name: "12 %", VatCode: "U12" },
    ].map((a) => ({
      Category: "Turnover",
      IsHidden: false,
      IsDefaultSalesAccount: false,
      ...a,
    })) as Row[],
  };

  economic = {
    /** The payment terms: e-conomic ignores the due date it is sent. */
    daysOfCredit: 14,
    customers: [] as Row[],
    drafts: [] as Row[],
    booked: [] as Row[],
    answers: new Map<string, Row>(),
    vatAccounts: [
      { vatCode: "U25", name: "Udgående (salg)", ratePercentage: 25 },
      { vatCode: "UY0", name: "Ydelser i EU", ratePercentage: 0 },
      { vatCode: "UEUV", name: "Varer i EU", ratePercentage: 0 },
      { vatCode: "Abr", name: "Salg uden for EU", ratePercentage: 0 },
      { vatCode: "OBPS", name: "Omvendt betalingspligt", ratePercentage: 0 },
      { vatCode: "U12", name: "12 %", ratePercentage: 12 },
    ] as Row[],
    zones: [
      "",
      "Indland",
      "EU",
      "Udland",
      "Momsfrit indland",
      "Omvendt",
      "Kunst",
    ],
    /** Product group -> VAT zone -> the sales account's VAT code. */
    groups: {
      1: { 1: "U25", 2: "UY0", 3: "Abr", 4: null, 5: "OBPS", 6: "U12" },
      2: { 1: "U25", 2: "UEUV", 3: "Abr", 4: null },
    } as Record<number, Record<number, string | null>>,
    products: [
      { productNumber: "10", name: "Konsulent", group: 1 },
      { productNumber: "20", name: "Varer", group: 2 },
    ],
  };

  fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const provider = url.host.includes("billysbilling")
      ? "billy"
      : url.host.includes("dinero")
        ? "dinero"
        : url.host.includes("e-conomic")
          ? "economic"
          : null;
    if (!provider) throw new Error(`Unexpected request to ${url.host}`);
    const request: FakeRequest = {
      provider,
      method: (init?.method ?? "GET").toUpperCase(),
      path: url.pathname.replace(/^\/v\d(\.\d)?/, ""),
      query: decodeURIComponent(url.search.slice(1)).replace(/\+/g, " "),
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : {},
    };
    this.requests.push(request);
    const answer = () => {
      if (provider === "billy") return this.answerBilly(request, url);
      if (provider === "dinero") return this.answerDinero(request, url);
      return this.answerEconomic(request);
    };
    return (await this.intercept?.(request, answer)) ?? answer();
  };

  /** Everything that changes something at a provider. */
  writes(provider: FakeRequest["provider"]) {
    return this.requests.filter(
      (r) => r.provider === provider && r.method !== "GET",
    );
  }

  /** VAT as the system rounds it; a negative credit note mirrors its invoice. */
  private rounded(vat: number, net: number) {
    return round(vat + Math.sign(net) * this.vatOffset);
  }

  private nextId(kind: string) {
    this.sequence += 1;
    return `${kind}-${this.prefix}-${this.sequence}`;
  }

  // Billy -------------------------------------------------------------------

  private billyTaxRate(productId: unknown, contactId: unknown) {
    const { products, rulesets, contacts, countryGroups, taxRates } =
      this.billy;
    const product = products.find((p) => p.id === productId);
    const ruleset = rulesets.find((r) => r.id === product?.salesTaxRulesetId);
    const country = contacts.find((c) => c.id === contactId)?.countryId ?? "DK";
    const rule = ((ruleset?.rules ?? []) as Row[]).find((r) => {
      if (r.countryId) return r.countryId === country;
      const group = countryGroups.find((g) => g.id === r.countryGroupId);
      return ((group?.memberCountryIds ?? []) as unknown[]).includes(country);
    });
    const id = rule?.taxRateId ?? ruleset?.fallbackTaxRateId ?? "tax-25";
    return taxRates.find((t) => t.id === id) as Row;
  }

  private answerBilly(r: FakeRequest, url: URL): Response {
    const { contacts, invoices, products } = this.billy;
    const [, resource, id] = r.path.split("/");
    if (resource === "organization") {
      return json({ organization: { id: `org-${this.prefix}` } });
    }
    if (resource === "taxRates") return json({ taxRates: this.billy.taxRates });
    if (resource === "countryGroups") {
      return json({ countryGroups: this.billy.countryGroups });
    }
    if (resource === "salesTaxRulesets") {
      const embed = url.searchParams.get("include")?.includes("rules:embed");
      return json({
        salesTaxRulesets: this.billy.rulesets.map(({ rules, ...set }) =>
          embed ? { ...set, rules } : set,
        ),
      });
    }
    if (resource === "products" && r.method === "GET")
      return json({ products });
    if (resource === "contactPersons") {
      return json({
        contactPersons: [{ id: "person-1", email: "faktura@kunde.test" }],
      });
    }
    if (resource === "contacts") {
      const found = contacts.find((c) => c.id === id);
      if (r.method === "POST") {
        const contact = {
          ...(r.body.contact as Row),
          id: this.nextId("contact"),
        };
        contacts.push(contact);
        return json({ contacts: [contact] });
      }
      if (!id) return json({ contacts });
      if (!found) return notFound();
      if (r.method === "PUT") Object.assign(found, r.body.contact);
      return json(
        r.method === "PUT" ? { contacts: [found] } : { contact: found },
      );
    }
    if (resource === "invoices") {
      if (r.path.endsWith("/emails")) return json({});
      const index = invoices.findIndex((i) => i.id === id);
      if (r.method === "POST") {
        const sent = r.body.invoice as Row;
        // Without a priority Billy keeps the lines in no particular order.
        const inOrder = [...(sent.lines as Row[])]
          .reverse()
          .sort((a, b) => Number(a.priority ?? 0) - Number(b.priority ?? 0));
        const lines = inOrder.map((line) => {
          const rate = this.billyTaxRate(line.productId, sent.contactId);
          const amount = round(Number(line.quantity) * Number(line.unitPrice));
          return {
            ...line,
            id: this.nextId("line"),
            taxRateId: rate.id,
            amount,
            tax: amount * Number(rate.rate),
          };
        });
        const net = round(lines.reduce((sum, l) => sum + l.amount, 0));
        const invoice = {
          ...sent,
          id: this.nextId("invoice"),
          exchangeRate:
            sent.exchangeRate ?? (sent.currencyId === "DKK" ? 1 : 7.5),
          amount: net,
          tax: this.rounded(
            lines.reduce((sum, l) => sum + l.tax, 0),
            net,
          ),
          lines,
        };
        invoices.push(invoice);
        return json({ invoices: [{ ...invoice, lines: undefined }] });
      }
      if (!id) {
        const state = url.searchParams.get("state");
        return json({
          invoices: invoices.filter((i) => !state || i.state === state),
        });
      }
      if (r.method === "DELETE") {
        if (index >= 0) invoices.splice(index, 1);
        return json({ meta: { deletedRecords: { invoices: [id] } } });
      }
      if (index < 0) return notFound();
      if (r.method === "PUT") {
        Object.assign(invoices[index], r.body.invoice, { invoiceNo: "77" });
        return json({ invoices: [invoices[index]] });
      }
      const embed = url.searchParams.get("include")?.includes("lines:embed");
      return json({
        invoice: embed
          ? invoices[index]
          : { ...invoices[index], lines: undefined },
      });
    }
    return notFound();
  }

  // Dinero ------------------------------------------------------------------

  /** The user deletes every invoice in Dinero, where only a draft can be. */
  deleteDineroInvoices() {
    for (const invoice of this.dinero.invoices.splice(0)) {
      this.dinero.deletedInvoices.push({
        ...invoice,
        Status: "Draft",
        PaymentStatus: "Draft",
        DeletedAt: "2026-12-24T10:00:00Z",
      });
    }
  }

  private answerDinero(r: FakeRequest, url: URL): Response {
    if (r.path === "/organizations") {
      return json(this.dinero.organizations.map((Id) => ({ Id })));
    }
    const path = r.path.replace(/^\/[^/]+/, "");
    const {
      contacts,
      accounts,
      vatTypes,
      deletedInvoices,
      deletedCreditNotes,
    } = this.dinero;
    if (path === "/vatTypes") return json(vatTypes);
    if (path === "/accounts/entry") {
      return json(this.dineroFields(url, accounts, "AccountNumber,Name"));
    }
    if (path.startsWith("/contacts")) {
      const guid = path.split("/")[2];
      if (r.method !== "GET" && !this.dineroAcceptsVat(r.body)) {
        return json({ code: 101, message: "Invalid vat number" }, 400);
      }
      if (r.method === "POST") {
        const contact = {
          ...upperKeys(r.body),
          ContactGuid: this.nextId("contact"),
        };
        contacts.push(contact);
        return json({ ContactGuid: contact.ContactGuid });
      }
      if (!guid) return this.dineroList(url, contacts);
      const found = contacts.find((c) => c.ContactGuid === guid);
      if (!found) return dineroNotFound();
      if (r.method === "PUT") Object.assign(found, upperKeys(r.body));
      return json(r.method === "PUT" ? {} : found);
    }
    const isNote = path.startsWith("/sales/creditnotes");
    if (!isNote && !path.startsWith("/invoices")) return dineroNotFound();
    const rows = isNote ? this.dinero.creditNotes : this.dinero.invoices;
    const [guid, action] = path
      .replace(isNote ? "/sales/creditnotes" : "/invoices", "")
      .split("/")
      .slice(1);
    if (!guid && r.method === "GET") {
      return this.dineroList(
        url,
        isNote ? rows : [...deletedInvoices, ...rows],
      );
    }
    if (!guid) {
      const lines = (r.body.productLines as Row[]).map((line) => {
        const account = accounts.find(
          (a) => a.AccountNumber === line.accountNumber,
        );
        const vat = vatTypes.find((v) => v.VatCode === account?.VatCode);
        const amount = round(
          Number(line.quantity) * Number(line.baseAmountValue),
        );
        // Dinero rounds the VAT of every line, not of the whole invoice.
        const lineVat = round(amount * Number(vat?.VatRate ?? 0));
        return { ...upperKeys(line), amount, lineVat };
      });
      const net = round(lines.reduce((sum, l) => sum + l.amount, 0));
      const vat = this.rounded(
        lines.reduce((sum, l) => sum + l.lineVat, 0),
        net,
      );
      const row = {
        ...upperKeys(r.body),
        ProductLines: lines,
        Guid: this.nextId(isNote ? "note" : "invoice"),
        TimeStamp: "ts-1",
        Status: "Draft",
        TotalExclVat: net,
        TotalVat: vat,
        TotalInclVat: round(net + vat),
      };
      rows.push(row);
      return json({ Guid: row.Guid, TimeStamp: row.TimeStamp });
    }
    const deleted = (isNote ? deletedCreditNotes : deletedInvoices).find(
      (i) => i.Guid === guid,
    );
    if (deleted && r.method === "GET" && !action) return json(deleted);
    const index = rows.findIndex((i) => i.Guid === guid);
    if (index < 0) return dineroNoVoucher();
    if (action === "email") return json({ Recipients: [] });
    if (action === "payments") {
      if (rows[index].Status === "Draft") {
        return json({ message: "The invoice is not booked" }, 400);
      }
      return json({ RemainingAmount: this.dineroRemaining.get(guid) });
    }
    if (action === "book") {
      if (r.body.Timestamp !== rows[index].TimeStamp) {
        return json({ message: "Outdated" }, 400);
      }
      Object.assign(rows[index], {
        Status: "Booked",
        TimeStamp: "ts-2",
        Number: 5,
      });
      return json(rows[index]);
    }
    if (r.method === "DELETE") {
      const [row] = rows.splice(index, 1);
      const deletedRow = { ...row, DeletedAt: "2026-12-24T10:00:00Z" };
      (isNote ? deletedCreditNotes : deletedInvoices).push(deletedRow);
      return json({});
    }
    return json(rows[index]);
  }

  private dineroList(url: URL, rows: Row[]) {
    const filter = url.searchParams
      .get("queryFilter")
      ?.match(/^(\w+) eq '(.*)'$/);
    return json({
      Collection: this.dineroFields(
        url,
        rows.filter(
          (row) => !filter || String(row[filter[1]] ?? "") === filter[2],
        ),
        "Guid",
      ),
    });
  }

  /** Dinero answers only the fields asked for, else a few of its own. */
  private dineroFields(url: URL, rows: Row[], byDefault: string) {
    const fields = (url.searchParams.get("fields") ?? byDefault).split(",");
    return rows.map((row) =>
      Object.fromEntries(
        fields.map((f) => [f, row[f.charAt(0).toUpperCase() + f.slice(1)]]),
      ),
    );
  }

  /** A contact in Denmark must have a Danish number, if any. */
  private dineroAcceptsVat({ countryKey, useCvr, vatNumber }: Row) {
    return (
      !vatNumber ||
      (countryKey !== "DK" && useCvr !== true) ||
      /^(DK)?\d{8}$/.test(String(vatNumber).replace(/\s/g, ""))
    );
  }

  // e-conomic ---------------------------------------------------------------

  private answerEconomic(r: FakeRequest): Response {
    const { customers, drafts, booked, groups, zones, vatAccounts } =
      this.economic;
    const [, resource, second, third] = r.path.split("/");
    if (resource === "layouts") {
      return json({ collection: [{ layoutNumber: 19, name: "Standard" }] });
    }
    if (resource === "vat-accounts") return json({ collection: vatAccounts });
    if (resource === "products") {
      const rows = this.economic.products.map(({ group, ...product }) => ({
        ...product,
        productGroup: { productGroupNumber: group },
      }));
      if (!second) return json({ collection: rows });
      const found = rows.find((p) => p.productNumber === second);
      return found ? json(found) : notFound();
    }
    if (resource === "product-groups" && third === "sales-accounts") {
      return json({
        collection: Object.entries(groups[Number(second)] ?? {}).map(
          ([zone, vatCode]) => ({
            salesAccount: {
              accountNumber: 1000 + Number(zone),
              name: `Salg ${zones[Number(zone)]}`,
              ...(vatCode ? { vatAccount: { vatCode } } : {}),
            },
            vatZone: {
              vatZoneNumber: Number(zone),
              name: zones[Number(zone)],
              enabledForCustomer: true,
            },
          }),
        ),
      });
    }
    if (resource === "customers") {
      if (r.method === "POST") {
        this.numbers += 1;
        const customer = { ...r.body, customerNumber: this.numbers };
        customers.push(customer);
        return json(customer, 201);
      }
      // The search by CVR number finds none; the plain list has them all.
      if (!second) {
        const isSearch = r.query.includes("filter=");
        return json({ collection: isSearch ? [] : customers });
      }
      const found = customers.find((c) => String(c.customerNumber) === second);
      if (!found) return notFound();
      if (r.method === "PUT") Object.assign(found, r.body);
      return json(found);
    }
    if (resource !== "invoices") return notFound();
    const key = r.headers.get("Idempotency-Key");
    const known = key ? this.economic.answers.get(key) : undefined;
    if (r.method === "POST" && known) return json(known, 201);
    if (second === "drafts") {
      if (r.method === "POST") {
        this.numbers += 1;
        const lines = r.body.lines as Row[];
        const zone = Number(
          ((r.body.recipient as Row).vatZone as Row).vatZoneNumber,
        );
        const rate = (line: Row) => {
          const number = (line.product as Row | undefined)?.productNumber;
          const group =
            this.economic.products.find((p) => p.productNumber === number)
              ?.group ?? 1;
          const code = groups[group]?.[zone];
          return Number(
            vatAccounts.find((v) => v.vatCode === code)?.ratePercentage ?? 0,
          );
        };
        const amount = (line: Row) =>
          round(Number(line.quantity) * Number(line.unitNetPrice));
        const net = round(lines.reduce((sum, l) => sum + amount(l), 0));
        const vat = this.rounded(
          lines.reduce((sum, l) => sum + (amount(l) * rate(l)) / 100, 0),
          net,
        );
        const draft = {
          exchangeRate: r.body.currency === "DKK" ? 100 : 746,
          ...r.body,
          dueDate: addDaysToDateStr(
            String(r.body.date),
            this.economic.daysOfCredit,
          ),
          draftInvoiceNumber: this.numbers,
          netAmount: net,
          vatAmount: vat,
          grossAmount: round(net + vat),
        };
        drafts.push(draft);
        if (key) this.economic.answers.set(key, draft);
        return json(draft, 201);
      }
      if (!third) return json({ collection: drafts });
      const index = drafts.findIndex(
        (d) => String(d.draftInvoiceNumber) === third,
      );
      if (index < 0) return notFound();
      if (r.method === "DELETE") {
        drafts.splice(index, 1);
        return json({ message: "Deleted invoice.", deletedCount: 1 });
      }
      return json(drafts[index]);
    }
    if (second === "booked") {
      if (r.method === "POST") {
        const number = (r.body.draftInvoice as Row).draftInvoiceNumber;
        const index = drafts.findIndex((d) => d.draftInvoiceNumber === number);
        if (index < 0) return notFound();
        this.numbers += 1;
        const [draft] = drafts.splice(index, 1);
        const invoice = {
          ...draft,
          draftInvoiceNumber: undefined,
          bookedInvoiceNumber: this.numbers,
        };
        booked.push(invoice);
        if (key) this.economic.answers.set(key, invoice);
        return json(invoice, 201);
      }
      if (!third) {
        const wanted = r.query.match(/references\.other\$eq:([^&]*)/)?.[1];
        return json({
          // The documented list has no lines; only the single invoice does.
          collection: booked
            .filter(
              (b) =>
                !wanted || (b.references as Row | undefined)?.other === wanted,
            )
            .map((b) => ({ ...b, lines: undefined })),
        });
      }
      const found = booked.find((b) => String(b.bookedInvoiceNumber) === third);
      return found ? json(found) : notFound();
    }
    return notFound();
  }
}
