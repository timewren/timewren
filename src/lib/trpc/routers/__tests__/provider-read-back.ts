/**
 * An export reads its draft back and compares it with the invoice. These
 * helpers let a small fake provider answer that read as a real system does
 * for an ordinary invoice: the lines it was sent, with 25 % VAT.
 */
import { db } from "@/lib/db";
import { companyProfiles } from "@/lib/db/schema";
import type { Account } from "../ext/__tests__/fixture";

type Row = Record<string, unknown>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Without this the seller has no VAT, and 25 % would be wrong. */
export async function registerForVat(acc: Account) {
  await db.insert(companyProfiles).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    name: "Firma",
    email: "firma@test.dk",
    vatRegistered: true,
  } as never);
}

const cents = (n: number) => Math.round(n * 100) / 100;

export function ordinaryAmounts(lines: Row[]) {
  const net = cents(
    lines.reduce(
      (sum, l) =>
        sum +
        Number(l.quantity) *
          Number(l.unitPrice ?? l.baseAmountValue ?? l.unitNetPrice),
      0,
    ),
  );
  const vat = cents(net * 0.25);
  return { net, vat, total: cents(net + vat) };
}

/** Wraps a fake provider's fetch; the read itself is not passed on to it. */
export function withReadBack(inner: Fetch): Fetch {
  const drafts = new Map<string, Row>();
  return async (url, init) => {
    const { pathname } = new URL(url);
    const method = init?.method ?? "GET";
    const draft = drafts.get(pathname);
    if (method === "GET" && draft) return Response.json(draft);

    const response = await inner(url, init);
    if (
      method !== "POST" ||
      !response.ok ||
      !/\/(invoices|invoices\/drafts)$/.test(pathname)
    ) {
      return response;
    }
    const sent = JSON.parse(String(init?.body)) as Row;
    const answer = (await response.clone().json()) as Row;
    const invoice = sent.invoice as Row | undefined;
    const { net, vat, total } = ordinaryAmounts(
      (invoice?.lines ?? sent.productLines ?? sent.lines) as Row[],
    );
    const [billy] = (answer.invoices ?? []) as Row[];
    if (billy) {
      drafts.set(`${pathname}/${billy.id}`, {
        invoice: { ...invoice, ...billy, amount: net, tax: vat },
      });
    } else if (answer.Guid) {
      drafts.set(`${pathname}/${answer.Guid}`, {
        ...sent,
        ...answer,
        TotalExclVat: net,
        TotalVat: vat,
        TotalInclVat: total,
      });
    } else {
      drafts.set(`${pathname}/${answer.draftInvoiceNumber}`, {
        ...sent,
        ...answer,
        netAmount: net,
        vatAmount: vat,
        grossAmount: total,
      });
    }
    return response;
  };
}
