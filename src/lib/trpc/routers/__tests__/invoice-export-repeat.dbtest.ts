/**
 * Eksport til Dinero og Billy efter dokumentationen: kontakter genfindes på
 * CVR-nummer og på alle sider, betalingsbetingelserne sendes i Dineros egne
 * felter, og et nyt forsøg efter en timeout genfinder kladden. Udbydernes
 * API'er er falske `fetch`, der svarer som deres dokumentation beskriver.
 */

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, invoices, users } from "@/lib/db/schema";
import { encrypt } from "@/lib/utils/encryption";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";
import { ordinaryAmounts, registerForVat } from "./provider-read-back";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

type Row = Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

/** Dinero: PascalCase i enkeltsvar, `fields`-navnene i lister. */
class FakeDinero {
  contacts: Row[] = [];
  invoices: Row[] = [];
  created: Row[] = [];
  createdContacts: Row[] = [];
  loseNextInvoiceAnswer = false;

  async handle(url: URL, init?: RequestInit) {
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/v1\/org-1/, "");
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
    if (path === "/contacts" && method === "GET") {
      return this.list(url, this.contacts, "name,contactGuid");
    }
    if (path === "/contacts" && method === "POST") {
      this.createdContacts.push(body);
      const ContactGuid = `contact-${this.createdContacts.length}`;
      this.contacts.push({ ...pascal(body), ContactGuid });
      return json({ ContactGuid });
    }
    if (path === "/invoices" && method === "GET") {
      return this.list(url, this.invoices, "Guid,ContactName,Date,Description");
    }
    if (path === "/invoices" && method === "POST") {
      this.created.push(body);
      const Guid = `invoice-${this.created.length}`;
      const { net, vat, total } = ordinaryAmounts(body.productLines as Row[]);
      this.invoices.push({
        ...pascal(body),
        Guid,
        TimeStamp: `ts-${Guid}`,
        Status: "Draft",
        TotalExclVat: net,
        TotalVat: vat,
        TotalInclVat: total,
      });
      if (this.loseNextInvoiceAnswer) {
        this.loseNextInvoiceAnswer = false;
        throw new TypeError("fetch failed");
      }
      return json({ Guid, TimeStamp: `ts-${Guid}` });
    }
    const one = this.invoices.find((i) => path === `/invoices/${i.Guid}`);
    if (one) return json(one);
    return json({ message: "Not found" }, 404);
  }

  private list(url: URL, rows: Row[], defaultFields: string) {
    const filter = url.searchParams.get("queryFilter");
    const match = filter?.match(/^(\w+) eq '(.*)'$/);
    if (filter && !match) return json({ message: "Bad filter" }, 400);
    const size = Number(url.searchParams.get("pageSize") ?? 100);
    const page = Number(url.searchParams.get("page") ?? 0);
    const fields = (url.searchParams.get("fields") ?? defaultFields).split(",");
    const found = rows
      .filter((r) => !match || String(r[match[1]] ?? "") === String(match[2]))
      .slice(page * size, (page + 1) * size)
      .map((r) =>
        Object.fromEntries(
          fields.map((f) => [f, r[f.charAt(0).toUpperCase() + f.slice(1)]]),
        ),
      );
    return json({ Collection: found });
  }
}

const pascal = (row: Row) =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k.charAt(0).toUpperCase() + k.slice(1),
      v,
    ]),
  );

/** Billy: kladder kan kun genfindes på kontakt, dato og beløb. */
class FakeBilly {
  drafts: Row[] = [];
  // Billys id'er er unikke; databasen deles med andre tests.
  prefix = `b-${Math.random().toString(36).slice(2, 10)}`;
  loseNextInvoiceAnswer = false;

  async handle(url: URL, init?: RequestInit) {
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/v2/, "");
    if (path === "/organization") return json({ organization: { id: "o" } });
    if (path === "/invoices" && method === "POST") {
      const { invoice } = JSON.parse(String(init?.body));
      const { net, vat } = ordinaryAmounts(invoice.lines);
      const draft = {
        ...invoice,
        id: `${this.prefix}-${this.drafts.length + 1}`,
        amount: net,
        tax: vat,
      };
      this.drafts.push(draft);
      if (this.loseNextInvoiceAnswer) {
        this.loseNextInvoiceAnswer = false;
        return json({ message: "Gateway timeout" }, 504);
      }
      return json({ invoices: [draft] });
    }
    if (path === "/invoices") return json({ invoices: this.drafts });
    const one = this.drafts.find((i) => path === `/invoices/${i.id}`);
    if (one) return json({ invoice: one });
    return json({ message: "Not found" }, 404);
  }
}

async function seedWorld(client: Row = {}) {
  const acc = await seedAccount();
  await registerForVat(acc);
  await db
    .update(users)
    .set({
      billyApiKey: encrypt("billy-key"),
      dineroApiKey: encrypt("dinero-key"),
      dineroOrganizationId: "org-1",
      dineroDefaultAccountNumber: 1000,
    } as never)
    .where(eq(users.id, acc.userId));
  const [row] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Eksportkunde ApS",
      ...client,
    } as never)
    .returning();
  return { acc, clientId: row.id };
}

async function seedInvoice(
  acc: Account,
  clientId: string,
  amount = "1000",
  dueDate?: string,
) {
  const [invoice] = await db
    .insert(invoices)
    .values({
      invoiceNumber: `E-${Math.random().toString(36).slice(2, 10)}`,
      clientId,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount,
      status: "sent",
      issueDate: new Date("2026-11-01"),
      dueDate: dueDate ? new Date(dueDate) : null,
    } as never)
    .returning();
  return invoice;
}

const linkOf = (id: string) =>
  db.query.invoices.findFirst({
    where: eq(invoices.id, id),
    columns: { dineroInvoiceGuid: true, billyInvoiceId: true },
  });

describe.skipIf(!enabled)("eksport til Dinero og Billy", () => {
  let dinero: FakeDinero;
  let billy: FakeBilly;
  beforeEach(() => {
    dinero = new FakeDinero();
    billy = new FakeBilly();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        return url.hostname.includes("dinero")
          ? dinero.handle(url, init)
          : billy.handle(url, init);
      }),
    );
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    // [due date, chosen days, days sent, due date sent]
    ["2026-12-01", undefined, 30, "2026-12-01"],
    ["2026-11-01", undefined, 0, "2026-11-01"],
    ["2026-12-01", 8, 8, "2026-11-09"],
    [undefined, undefined, 14, "2026-11-15"],
  ])("sends the terms: due %s, chosen %s", async (due, chosen, days, sent) => {
    const { acc, clientId } = await seedWorld({ billyId: "contact-1" });
    const api = webCaller(acc).integrations;
    const first = await seedInvoice(acc, clientId, "1000", due);
    await api.exportInvoiceToDinero({
      invoiceId: first.id,
      paymentTermsDays: chosen,
    });
    expect(dinero.created[0].paymentConditionType).toBe(
      days === 0 ? "NettoCash" : "Netto",
    );
    expect(dinero.created[0].paymentConditionNumberOfDays).toBe(
      days === 0 ? undefined : days,
    );
    const second = await seedInvoice(acc, clientId, "1000", due);
    await api.exportInvoiceToBilly({
      invoiceId: second.id,
      productId: "p",
      paymentTermsDays: chosen,
    });
    expect(billy.drafts[0].dueDate).toBe(sent);
  });

  it("Dinero: en kontakt med samme CVR-nummer genbruges", async () => {
    dinero.contacts.push({
      ContactGuid: "findes",
      Name: "Eksportkunde ApS",
      VatNumber: "12345678",
    });
    const { acc, clientId } = await seedWorld({ cvrNumber: "12345678" });
    const invoice = await seedInvoice(acc, clientId);
    await webCaller(acc).integrations.exportInvoiceToDinero({
      invoiceId: invoice.id,
    });
    expect(dinero.createdContacts).toHaveLength(0);
    expect(dinero.created[0].contactGuid).toBe("findes");
  });

  it("Dinero: de valgte betalingsdage sendes i de dokumenterede felter", async () => {
    const { acc, clientId } = await seedWorld();
    const invoice = await seedInvoice(acc, clientId);
    await webCaller(acc).integrations.exportInvoiceToDinero({
      invoiceId: invoice.id,
      paymentTermsDays: 30,
    });
    expect(dinero.created[0]).toMatchObject({
      paymentConditionType: "Netto",
      paymentConditionNumberOfDays: 30,
    });
    expect(dinero.created[0]).not.toHaveProperty("paymentDate");
  });

  it("Dinero: kontakt nummer 150 kan importeres, med mail og CVR-nummer", async () => {
    dinero.contacts = Array.from({ length: 150 }, (_, i) => ({
      ContactGuid: `c-${i + 1}`,
      Name: `Kunde ${i + 1}`,
      Email: `k${i + 1}@kunde.test`,
      VatNumber: String(10_000_000 + i + 1),
      IsPerson: false,
    }));
    const { acc } = await seedWorld();
    const result = await webCaller(acc).integrations.syncDineroToTimeTrack({
      contactIds: ["c-150", "slettet"],
    });
    expect(result).toEqual({ imported: 1, total: 1, notFound: 1 });
    const client = await db.query.clients.findFirst({
      where: eq(clients.dineroId, "c-150"),
    });
    expect(client).toMatchObject({
      name: "Kunde 150",
      email: "k150@kunde.test",
      cvrNumber: "10000150",
    });
  });

  it("Dinero: et nyt forsøg efter et tabt svar giver én faktura og én kontakt", async () => {
    const { acc, clientId } = await seedWorld();
    const invoice = await seedInvoice(acc, clientId);
    const api = webCaller(acc).integrations;
    dinero.loseNextInvoiceAnswer = true;
    await expect(
      api.exportInvoiceToDinero({ invoiceId: invoice.id }),
    ).rejects.toThrow();
    expect((await linkOf(invoice.id))?.dineroInvoiceGuid).toBeNull();

    await api.exportInvoiceToDinero({ invoiceId: invoice.id });
    expect(dinero.created).toHaveLength(1);
    expect(dinero.createdContacts).toHaveLength(1);
    expect((await linkOf(invoice.id))?.dineroInvoiceGuid).toBe("invoice-1");
  });

  it("Dinero: er beløbet ændret siden, bliver den gamle kladde ikke brugt", async () => {
    const { acc, clientId } = await seedWorld();
    const invoice = await seedInvoice(acc, clientId);
    const api = webCaller(acc).integrations;
    dinero.loseNextInvoiceAnswer = true;
    await api.exportInvoiceToDinero({ invoiceId: invoice.id }).catch(() => {});
    await db
      .update(invoices)
      .set({ amount: "2000" })
      .where(eq(invoices.id, invoice.id));
    await expect(
      api.exportInvoiceToDinero({ invoiceId: invoice.id }),
    ).rejects.toThrow(/Slet kladden i Dinero/);
    // Er kladden slettet i Dinero, går eksporten igennem, når brugeren har
    // svaret, at den ikke er der.
    dinero.invoices = [];
    const [question] = await webCaller(acc).accountingVat.questions({
      provider: "dinero",
      invoiceIds: [invoice.id],
    });
    await api.exportInvoiceToDinero({
      invoiceId: invoice.id,
      checkedAttemptId: question.earlierAttemptId ?? undefined,
    });
    expect(dinero.created).toHaveLength(2);
  });

  it("Billy: et nyt forsøg efter et 504 genfinder kladden", async () => {
    const { acc, clientId } = await seedWorld({ billyId: "contact-1" });
    const first = await seedInvoice(acc, clientId);
    const other = await seedInvoice(acc, clientId);
    const api = webCaller(acc).integrations;
    // En anden faktura med samme kunde, dato og beløb er allerede koblet.
    await api.exportInvoiceToBilly({ invoiceId: other.id, productId: "p" });
    billy.loseNextInvoiceAnswer = true;
    await expect(
      api.exportInvoiceToBilly({ invoiceId: first.id, productId: "p" }),
    ).rejects.toThrow();

    await api.exportInvoiceToBilly({ invoiceId: first.id, productId: "p" });
    expect(billy.drafts).toHaveLength(2);
    expect((await linkOf(first.id))?.billyInvoiceId).toBe(`${billy.prefix}-2`);
    expect((await linkOf(other.id))?.billyInvoiceId).toBe(`${billy.prefix}-1`);
  });
});
