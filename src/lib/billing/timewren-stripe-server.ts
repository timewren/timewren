import type Stripe from "stripe";
import { OFFERED_CANCELLATION_REASONS } from "@/lib/billing/cancellation";
import {
  includedSeatsForTier,
  maxSeatsForTier,
  TIMEWREN_DESKTOP_LIFETIME_PRICE_EUR,
} from "@/lib/config";
import {
  isPerSeatTier,
  TIMEWREN_DESKTOP_LOOKUP_KEY,
  TIMEWREN_LOOKUP_KEYS,
  TIMEWREN_PAID_TIERS,
  TIMEWREN_STRIPE_BRAND,
  TIMEWREN_YEARLY_MONTHS,
  type TimewrenPaidTier,
  timewrenYearlyPriceIds,
} from "./timewren-stripe";

/**
 * Stripe-opslag for TimeWren Cloud: priser på lookup_key og portalens
 * opsætning. Klienten gives udefra, så tests aldrig rammer rigtig Stripe.
 */

export type TimewrenPrices = Record<TimewrenPaidTier, Stripe.Price>;

const PRICE_CACHE_MS = 10 * 60 * 1000;
let priceCache: { at: number; prices: TimewrenPrices } | null = null;
let yearlyCache: { at: number; key: string; prices: TimewrenPrices } | null =
  null;

/** Kun til tests. */
export function resetTimewrenStripeCache() {
  priceCache = null;
  yearlyCache = null;
}

/**
 * De fire månedlige EUR-priser, slået op på lookup_key. Fejler højt, hvis en
 * mangler eller ikke er EUR, i stedet for at sende kunden til en forkert pris.
 */
export async function timewrenPrices(stripe: Stripe): Promise<TimewrenPrices> {
  if (priceCache && Date.now() - priceCache.at < PRICE_CACHE_MS) {
    return priceCache.prices;
  }
  const list = await stripe.prices.list({
    lookup_keys: TIMEWREN_PAID_TIERS.map((t) => TIMEWREN_LOOKUP_KEYS[t]),
    active: true,
    limit: 10,
  });
  const prices = {} as TimewrenPrices;
  for (const tier of TIMEWREN_PAID_TIERS) {
    const price = list.data.find(
      (p) => p.lookup_key === TIMEWREN_LOOKUP_KEYS[tier],
    );
    if (price?.currency !== "eur") {
      throw new Error(`TimeWren Stripe price missing for ${tier}`);
    }
    prices[tier] = price;
  }
  priceCache = { at: Date.now(), prices };
  return prices;
}

/**
 * De fire årspriser fra miljøet (TIMEWREN_YEARLY_PRICE_ENV), eller null når
 * årsbetaling ikke er sat op. Hver pris skal være aktiv, løbende pr. år i EUR,
 * have månedsprisens momsbehandling og koste præcis TIMEWREN_YEARLY_MONTHS
 * gange månedsprisen. Ellers fejler den højt: en forkert årspris må aldrig
 * sælges.
 */
export async function timewrenYearlyPrices(
  stripe: Stripe,
  monthly: TimewrenPrices,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<TimewrenPrices | null> {
  const ids = timewrenYearlyPriceIds(env);
  if (!ids) return null;
  const key = TIMEWREN_PAID_TIERS.map((t) => ids[t]).join(",");
  if (
    yearlyCache &&
    yearlyCache.key === key &&
    Date.now() - yearlyCache.at < PRICE_CACHE_MS
  ) {
    return yearlyCache.prices;
  }
  const prices = {} as TimewrenPrices;
  for (const tier of TIMEWREN_PAID_TIERS) {
    const price = await stripe.prices.retrieve(ids[tier]);
    const month = monthly[tier];
    if (
      !price.active ||
      price.currency !== "eur" ||
      price.type !== "recurring" ||
      price.recurring?.interval !== "year" ||
      price.recurring.interval_count !== 1 ||
      month.unit_amount === null ||
      price.unit_amount !== month.unit_amount * TIMEWREN_YEARLY_MONTHS ||
      price.tax_behavior !== month.tax_behavior
    ) {
      throw new Error(`TimeWren Stripe yearly price wrong for ${tier}`);
    }
    prices[tier] = price;
  }
  yearlyCache = { at: Date.now(), key, prices };
  return prices;
}

/**
 * Desktop-livstidslicensens pris, slået op på lookup_key. Fejler højt, hvis
 * den mangler eller ikke er en engangspris på præcis
 * TIMEWREN_DESKTOP_LIFETIME_PRICE_EUR i EUR: en forkert pris må aldrig sælge
 * licensen til et andet beløb.
 */
export async function timewrenDesktopPrice(
  stripe: Stripe,
): Promise<Stripe.Price> {
  const list = await stripe.prices.list({
    lookup_keys: [TIMEWREN_DESKTOP_LOOKUP_KEY],
    active: true,
    limit: 1,
  });
  const price = list.data.find(
    (p) => p.lookup_key === TIMEWREN_DESKTOP_LOOKUP_KEY,
  );
  if (
    price?.currency !== "eur" ||
    price.type !== "one_time" ||
    price.unit_amount !== TIMEWREN_DESKTOP_LIFETIME_PRICE_EUR * 100
  ) {
    throw new Error("TimeWren Stripe desktop price missing or wrong");
  }
  return price;
}

/**
 * Årspriserne til portalen. En forkert årspris må ikke lukke portalen for
 * kunder på månedspriser: så logges fejlen, og portalen tilbyder kun
 * månedspriserne (checkout med år afvises stadig i timewrenYearlyPrices).
 */
async function portalYearlyPrices(
  stripe: Stripe,
  monthly: TimewrenPrices,
  env: Readonly<Record<string, string | undefined>>,
): Promise<TimewrenPrices | null> {
  try {
    return await timewrenYearlyPrices(stripe, monthly, env);
  } catch (err) {
    console.error(
      "[TimeWren billing] yearly prices skipped in portal",
      err instanceof Error ? err.message : "unknown",
    );
    return null;
  }
}

/**
 * Kundeportalens opsætning for TimeWren (skift plan og sæder, kort, opsig,
 * fakturaer). `STRIPE_TIMEWREN_PORTAL_CONFIGURATION` vinder; ellers genbruges
 * en opsætning med metadata brand=timewren, eller den oprettes én gang. Kontoens
 * standardportal (TimeTracks desktop-licenser) røres ikke.
 */
export async function timewrenPortalConfiguration(
  stripe: Stripe,
  appUrl: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const fromEnv = env.STRIPE_TIMEWREN_PORTAL_CONFIGURATION?.trim();
  if (fromEnv) return fromEnv;

  const existing = await stripe.billingPortal.configurations.list({
    active: true,
    limit: 100,
  });
  const found = existing.data.find(
    (c) => c.metadata?.brand === TIMEWREN_STRIPE_BRAND,
  );
  // Reconcile on each portal session, including after a price was removed.
  const monthly = await timewrenPrices(stripe);
  const yearly = await portalYearlyPrices(stripe, monthly, env);
  if (found) {
    const features = portalFeatureUpdates(found) ?? {};
    const wanted = portalProducts(monthly, yearly);
    if (!portalHasPrices(found, wanted)) {
      features.subscription_update = {
        ...features.subscription_update,
        products: wanted,
      };
    }
    if (Object.keys(features).length > 0) {
      await stripe.billingPortal.configurations.update(found.id, { features });
    }
    return found.id;
  }

  const created = await stripe.billingPortal.configurations.create(
    portalConfigurationParams(monthly, appUrl, yearly),
  );
  return created.id;
}

type PortalProduct =
  Stripe.BillingPortal.ConfigurationCreateParams.Features.SubscriptionUpdate.Product;

/**
 * Produkterne kunden kan skifte mellem i portalen: alle månedspriser og,
 * når de er sat op, årspriserne. Sæder kan kun rettes på Team/Business.
 */
function portalProducts(
  prices: TimewrenPrices,
  yearly: TimewrenPrices | null,
): PortalProduct[] {
  const byProduct = new Map<string, PortalProduct>();
  for (const tier of TIMEWREN_PAID_TIERS) {
    for (const price of yearly
      ? [prices[tier], yearly[tier]]
      : [prices[tier]]) {
      const product =
        typeof price.product === "string" ? price.product : price.product.id;
      const entry = byProduct.get(product) ?? {
        product,
        prices: [],
        adjustable_quantity: { enabled: false },
      };
      if (!entry.prices.includes(price.id)) entry.prices.push(price.id);
      if (isPerSeatTier(tier)) {
        entry.adjustable_quantity = {
          enabled: true,
          minimum: includedSeatsForTier(tier),
          maximum: maxSeatsForTier(tier),
        };
      }
      byProduct.set(product, entry);
    }
  }
  return [...byProduct.values()];
}

/** Tilbyder en eksisterende opsætning præcis de ønskede priser? */
function portalHasPrices(
  config: Stripe.BillingPortal.Configuration,
  wanted: PortalProduct[],
): boolean {
  const products = config.features?.subscription_update?.products ?? [];
  return (
    products.length === wanted.length &&
    wanted.every(({ product, prices }) => {
      const current = products.find((p) => p.product === product)?.prices;
      return (
        current?.length === prices.length &&
        prices.every((id) => current.includes(id))
      );
    })
  );
}

/** Årsagsvalget ved opsigelse i portalen (#1292); webhooken gemmer svaret. */
const CANCELLATION_REASON_FEATURE = {
  enabled: true,
  options: [...OFFERED_CANCELLATION_REASONS],
} satisfies Stripe.BillingPortal.ConfigurationCreateParams.Features.SubscriptionCancel.CancellationReason;

/**
 * Det, en eksisterende TimeWren-opsætning mangler, eller null. Ældre
 * opsætninger afslutter prøven og fakturerer straks ved plan- eller sædeskift
 * (før continue_trial) og spørger ikke om årsagen ved opsigelse (før #1292).
 */
export function portalFeatureUpdates(
  found: Pick<Stripe.BillingPortal.Configuration, "features">,
): Stripe.BillingPortal.ConfigurationUpdateParams.Features | null {
  const features: Stripe.BillingPortal.ConfigurationUpdateParams.Features = {};
  if (
    found.features?.subscription_update?.trial_update_behavior !==
    "continue_trial"
  ) {
    features.subscription_update = { trial_update_behavior: "continue_trial" };
  }
  const reason = found.features?.subscription_cancel?.cancellation_reason;
  if (
    !reason?.enabled ||
    OFFERED_CANCELLATION_REASONS.some((o) => !reason.options?.includes(o))
  ) {
    features.subscription_cancel = {
      cancellation_reason: CANCELLATION_REASON_FEATURE,
    };
  }
  return Object.keys(features).length > 0 ? features : null;
}

export function portalConfigurationParams(
  prices: TimewrenPrices,
  appUrl: string,
  yearly: TimewrenPrices | null = null,
): Stripe.BillingPortal.ConfigurationCreateParams {
  const base = appUrl.replace(/\/+$/, "");
  return {
    business_profile: {
      headline: "TimeWren",
      privacy_policy_url: `${base}/privacy`,
      terms_of_service_url: `${base}/terms`,
    },
    default_return_url: `${base}/dashboard/settings/subscription`,
    features: {
      customer_update: {
        enabled: true,
        allowed_updates: ["email", "name", "address", "tax_id"],
      },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: {
        enabled: true,
        mode: "at_period_end",
        cancellation_reason: CANCELLATION_REASON_FEATURE,
      },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price", "quantity", "promotion_code"],
        proration_behavior: "create_prorations",
        // Stripes standard (end_trial) ville opkræve en Team-kunde, der
        // retter sæder på dag 2, før de lovede 14 dage er gået.
        trial_update_behavior: "continue_trial",
        products: portalProducts(prices, yearly),
      },
    },
    metadata: { brand: TIMEWREN_STRIPE_BRAND },
  };
}
