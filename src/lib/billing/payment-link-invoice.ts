import type Stripe from "stripe";
import { toIntlLocale } from "@/i18n/format-locale";
import { type AluntaInvoice, alunta } from "@/lib/alunta";
import type { subscriptions } from "@/lib/db/schema";
import { getStripe } from "@/lib/stripe";
import { aluntaInvoiceNumber, isOwnAluntaInvoice } from "./alunta-invoice";

/**
 * Den ene faktura bag betalingslinket i rykkermailen (#1299). Kun læsning hos
 * udbyderen. En faktura, der ikke sikkert hører til abonnementet, giver null.
 */

export type PaymentProvider = "stripe" | "alunta";

type Sub = Pick<
  typeof subscriptions.$inferSelect,
  | "aluntaCustomerId"
  | "aluntaSubscriptionId"
  | "stripeCustomerId"
  | "stripeSubscriptionId"
>;

export interface LinkInvoice {
  id: string;
  number: string;
  /** Det, der mangler at blive betalt, i mindste enhed. */
  outstanding: number;
  currency: string;
  state: "open" | "paid" | "cancelled" | "credited";
  /** Udbyderens betalingsside. Kun sat, når fakturaen er åben. */
  payUrl: string | null;
}

/** Fakturaer dateret efter restancens start er ikke den, betalingen fejlede på. */
const DATE_SLACK_MS = 24 * 60 * 60 * 1000;

/** Udbydernes egne betalingssider. Kunden sendes aldrig andre steder hen. */
const PAY_HOSTS = {
  alunta: "app.alunta.com",
  stripe: "invoice.stripe.com",
} as const;

function payPageUrl(
  value: unknown,
  provider: keyof typeof PAY_HOSTS,
): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  const trusted =
    url.protocol === "https:" &&
    url.host === PAY_HOSTS[provider] &&
    !url.username &&
    !url.password;
  return trusted ? url.href : null;
}

type AluntaPayable = AluntaInvoice & {
  outstanding?: number;
  is_cancelled?: boolean;
  pay_url?: string | null;
  invoice_lines?: { subscription_uuid?: string | null }[];
};

/** Kundens kopi kan have regnskabssystemets nummer i stedet for Aluntas. */
function aluntaNumber(inv: AluntaInvoice): string | null {
  const doc = inv.document_number as unknown as {
    value?: string | null;
    status?: string;
  } | null;
  return doc?.status === "final" && doc.value
    ? doc.value
    : aluntaInvoiceNumber({ ...inv, document_number: null });
}

function fromAlunta(inv: AluntaPayable, sub: Sub): LinkInvoice | null {
  if (
    !sub.aluntaSubscriptionId ||
    !isOwnAluntaInvoice(inv, sub.aluntaCustomerId)
  )
    return null;
  // En faktura med linjer fra flere abonnementer hører ikke entydigt til dette.
  const owners = new Set(
    (inv.invoice_lines ?? []).flatMap((line) => line.subscription_uuid ?? []),
  );
  if (owners.size !== 1 || !owners.has(sub.aluntaSubscriptionId)) return null;

  const number = aluntaNumber(inv);
  const { outstanding } = inv;
  if (!number || !inv.currency || typeof outstanding !== "number") return null;
  const base = { id: inv.uuid, number, outstanding, currency: inv.currency };
  if (inv.is_cancelled !== false)
    return inv.is_cancelled
      ? { ...base, state: "cancelled", payUrl: null }
      : null;
  if (inv.status === "credited" || inv.status === "creditnote")
    return { ...base, state: "credited", payUrl: null };
  if (inv.status === "paid" || inv.status === "overpaid")
    return { ...base, state: "paid", payUrl: null };
  if (!["issued", "partially_paid", "overdue"].includes(inv.status))
    return null;
  return outstanding > 0
    ? { ...base, state: "open", payUrl: payPageUrl(inv.pay_url, "alunta") }
    : { ...base, state: "paid", payUrl: null };
}

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

function fromStripe(inv: Stripe.Invoice, sub: Sub): LinkInvoice | null {
  const owner = inv.parent?.subscription_details?.subscription;
  if (
    !sub.stripeCustomerId ||
    !sub.stripeSubscriptionId ||
    idOf(inv.customer) !== sub.stripeCustomerId ||
    idOf(owner) !== sub.stripeSubscriptionId ||
    !inv.id ||
    !inv.number
  ) {
    return null;
  }
  const base = {
    id: inv.id,
    number: inv.number,
    outstanding: inv.amount_remaining,
    currency: inv.currency.toUpperCase(),
  };
  if (inv.status === "void")
    return { ...base, state: "cancelled", payUrl: null };
  if (inv.status === "paid") {
    const credited =
      inv.amount_paid === 0 && inv.pre_payment_credit_notes_amount > 0;
    return { ...base, state: credited ? "credited" : "paid", payUrl: null };
  }
  if (inv.status !== "open") return null;
  return inv.amount_remaining > 0
    ? {
        ...base,
        state: "open",
        payUrl: payPageUrl(inv.hosted_invoice_url, "stripe"),
      }
    : { ...base, state: "paid", payUrl: null };
}

const isPayable = (inv: LinkInvoice | null): inv is LinkInvoice =>
  inv?.state === "open" && !!inv.payUrl;

/**
 * Den nyeste åbne faktura fra før restancen begyndte, som kan betales online.
 * Kaster, når udbyderen fejler.
 */
export async function findPayableInvoice(
  provider: PaymentProvider,
  sub: Sub,
  pastDueSince: Date,
): Promise<LinkInvoice | null> {
  const latest = pastDueSince.getTime() + DATE_SLACK_MS;
  if (provider === "alunta") {
    if (!sub.aluntaCustomerId) return null;
    // Nyeste først. Alunta kan ignorere filteret; fromAlunta tjekker kunden.
    const { data } = await alunta.invoices.list({
      customer_uuid: sub.aluntaCustomerId,
      per_page: "100",
    });
    return (
      data
        .filter((inv) => !!inv.date && Date.parse(inv.date) <= latest)
        .sort((a, b) => Date.parse(b.date ?? "") - Date.parse(a.date ?? ""))
        .map((inv) => fromAlunta(inv, sub))
        .find(isPayable) ?? null
    );
  }
  if (!sub.stripeCustomerId || !sub.stripeSubscriptionId) return null;
  const { data } = await getStripe().invoices.list({
    customer: sub.stripeCustomerId,
    subscription: sub.stripeSubscriptionId,
    status: "open",
    limit: 100,
  });
  return (
    data
      .filter((inv) => inv.created * 1000 <= latest)
      .sort((a, b) => b.created - a.created)
      .map((inv) => fromStripe(inv, sub))
      .find(isPayable) ?? null
  );
}

/** Fakturaen, som den er nu. Null, når den ikke findes eller ikke er kundens. */
export async function getLinkInvoice(
  provider: PaymentProvider,
  sub: Sub,
  id: string,
): Promise<LinkInvoice | null> {
  try {
    const invoice =
      provider === "alunta"
        ? fromAlunta((await alunta.invoices.get(id)).data, sub)
        : fromStripe(await getStripe().invoices.retrieve(id), sub);
    return invoice?.id === id ? invoice : null;
  } catch (err) {
    const { status, code } = err as { status?: number; code?: string };
    if (status === 404 || code === "resource_missing") return null;
    throw err;
  }
}

/** Beløbet, der mangler, fx "98,75 kr.". */
export function formatOutstanding(
  invoice: Pick<LinkInvoice, "outstanding" | "currency">,
  locale: string,
): string {
  const format = new Intl.NumberFormat(toIntlLocale(locale), {
    style: "currency",
    currency: invoice.currency,
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(invoice.outstanding / 10 ** digits);
}
