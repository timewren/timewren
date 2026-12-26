import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { accountBrand } from "@/lib/auth/account-brand";
import type { db as DbHandle } from "@/lib/db";
import { members, subscriptions, users, verifications } from "@/lib/db/schema";
import { getSigningSecret } from "@/lib/security/signing-secret";
import { isStoreManaged } from "@/lib/store-billing/state";
import { isAluntaEnabled, isBillingEnabled } from "./billing-enabled";
import { isAfterMailStart } from "./mail-start";
import {
  findPayableInvoice,
  type LinkInvoice,
  type PaymentProvider,
} from "./payment-link-invoice";
import { isStripeBillingBrand } from "./timewren-stripe";

/**
 * Login-frit link fra rykkermailen til betaling af én faktura (#1299).
 *
 * Tokenet er signeret, bundet til abonnement, modtager, restanceperiode,
 * udbyder og faktura, udløber efter PAYMENT_LINK_TTL_MS og kan kun bruges én
 * gang. Adgangen tjekkes igen ved klikket. Slukket uden
 * DUNNING_INVOICE_LINK_FROM (mail-start.ts), også for links, der er sendt.
 */

type Db = typeof DbHandle;
type Subscription = typeof subscriptions.$inferSelect;

/** Opslagene i én rykkerkørsel, så modtagerne deler abonnementets faktura. */
export type InvoiceLookups = Map<PaymentProvider, Promise<LinkInvoice | null>>;

export const PAYMENT_LINK_PATH = "/api/billing/pay-invoice";

/** Dækker en mail, der først læses efter en weekend. */
export const PAYMENT_LINK_TTL_MS = 72 * 60 * 60 * 1000;

export interface PaymentLinkClaims {
  subscriptionId: string;
  userId: string;
  pastDueSince: number;
  provider: PaymentProvider;
  invoiceId: string;
  expiresAt: number;
}

function sign(payload: string): string {
  // Præfikset holder signaturen adskilt fra appens øvrige HMAC-tokens.
  return createHmac("sha256", getSigningSecret())
    .update(`payment-link:v2:${payload}`)
    .digest("base64url");
}

export function createPaymentLinkToken(
  claims: Omit<PaymentLinkClaims, "expiresAt">,
  now = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify([
      claims.subscriptionId,
      claims.userId,
      claims.pastDueSince,
      claims.provider,
      claims.invoiceId,
      now + PAYMENT_LINK_TTL_MS,
    ]),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** Null ved ugyldig, ændret eller udløbet token. */
export function verifyPaymentLinkToken(
  token: string,
  now = Date.now(),
): PaymentLinkClaims | null {
  const [payload, signature, rest] = token.split(".");
  if (!payload || !signature || rest !== undefined) return null;
  const actual = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (actual.length !== expected.length) return null;
  if (!timingSafeEqual(actual, expected)) return null;
  // Signaturen er vores egen, så indholdet har formen fra createPaymentLinkToken.
  const [subscriptionId, userId, pastDueSince, provider, invoiceId, expiresAt] =
    JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as [
      string,
      string,
      number,
      PaymentProvider,
      string,
      number,
    ];
  if (expiresAt <= now) return null;
  return {
    subscriptionId,
    userId,
    pastDueSince,
    provider,
    invoiceId,
    expiresAt,
  };
}

/**
 * Hvor fakturaen betales. TimeTrack-rækker kan have historiske Stripe-id'er
 * fra før Alunta, så Stripe vælges kun for konti på et Stripe-betalende brand.
 */
export async function paymentProviderFor(
  db: Db,
  sub: Pick<Subscription, "stripeCustomerId" | "aluntaCustomerId">,
  userId: string,
): Promise<PaymentProvider | null> {
  if (isStripeBillingBrand(await accountBrand(db, userId))) {
    return sub.stripeCustomerId ? "stripe" : null;
  }
  return isAluntaEnabled() && sub.aluntaCustomerId ? "alunta" : null;
}

/** Må modtageren betale for abonnementet: ejer eller admin og ikke spærret. */
async function hasPaymentAccess(
  db: Db,
  sub: Subscription,
  userId: string,
): Promise<boolean> {
  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { banned: true },
  });
  if (!user || user.banned) return false;
  if (!sub.organizationId) return sub.userId === userId;
  const membership = await db.query.members.findFirst({
    where: and(
      eq(members.organizationId, sub.organizationId),
      eq(members.userId, userId),
      inArray(members.role, ["owner", "admin"]),
    ),
    columns: { id: true },
  });
  return !!membership;
}

/**
 * Linket til mailen og den faktura, det betaler. Null, når funktionen er
 * slukket for restancen, modtageren ikke må betale, eller der ikke er en åben
 * faktura med betalingsside. Kaster, når udbyderen fejler.
 */
export async function buildPaymentLink(
  db: Db,
  sub: Subscription,
  userId: string,
  appUrl: string,
  invoices: InvoiceLookups = new Map(),
): Promise<{ url: string; invoice: LinkInvoice } | null> {
  const { pastDueSince } = sub;
  if (
    !pastDueSince ||
    !isAfterMailStart("DUNNING_INVOICE_LINK_FROM", pastDueSince)
  ) {
    return null;
  }
  const provider = await paymentProviderFor(db, sub, userId);
  if (!provider || !(await hasPaymentAccess(db, sub, userId))) return null;
  const lookup =
    invoices.get(provider) ?? findPayableInvoice(provider, sub, pastDueSince);
  invoices.set(provider, lookup);
  const invoice = await lookup;
  if (!invoice) return null;
  const token = createPaymentLinkToken({
    subscriptionId: sub.id,
    userId,
    pastDueSince: pastDueSince.getTime(),
    provider,
    invoiceId: invoice.id,
  });
  return { url: `${appUrl}${PAYMENT_LINK_PATH}?token=${token}`, invoice };
}

/**
 * Abonnementet, hvis modtageren stadig har adgang. `inArrears` er false, når
 * restancen fra mailen er slut: siden må så vise, at fakturaen er betalt, men
 * linket kan ikke bruges til at betale.
 */
export async function resolvePaymentLink(db: Db, claims: PaymentLinkClaims) {
  if (
    !isBillingEnabled() ||
    !isAfterMailStart("DUNNING_INVOICE_LINK_FROM", claims.pastDueSince)
  ) {
    return null;
  }
  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.id, claims.subscriptionId),
  });
  if (!sub || isStoreManaged(sub)) return null;
  if (!(await hasPaymentAccess(db, sub, claims.userId))) return null;
  if ((await paymentProviderFor(db, sub, claims.userId)) !== claims.provider) {
    return null;
  }
  return {
    sub,
    inArrears:
      sub.status === "past_due" &&
      sub.pastDueSince?.getTime() === claims.pastDueSince,
  };
}

const claimId = (token: string) =>
  `payment-link:${createHash("sha256").update(token).digest("hex")}`;

export async function isPaymentLinkUsed(db: Db, token: string) {
  return !!(await db.query.verifications.findFirst({
    where: eq(verifications.id, claimId(token)),
    columns: { id: true },
  }));
}

/** Atomisk engangsbrug på primærnøglen. False, når linket allerede er brugt. */
export async function claimPaymentLink(
  db: Db,
  token: string,
  claims: PaymentLinkClaims,
): Promise<boolean> {
  const id = claimId(token);
  const rows = await db
    .insert(verifications)
    .values({
      id,
      identifier: id,
      value: claims.userId,
      expiresAt: new Date(claims.expiresAt),
    })
    .onConflictDoNothing()
    .returning({ id: verifications.id });
  return rows.length > 0;
}
