import type { PurchasesOfferings, PurchasesPackage } from 'react-native-purchases';
import type { PurchaseBlockedReason, StoreBillingConfig, StoreCycle, StorePlanTier, StorePlatform, StoreProduct, StoreSubscription } from './store-billing-api';
import type { TxKeyPath } from '~/lib/i18n';
import { Platform } from 'react-native';
import { isTRPCClientError } from '~/lib/api';

/**
 * Ren købslogik: produkter fra serverens config, butikkens priser, købsforespørgsler
 * og fejltekster. Ingen kald til butikken eller serveren her (se purchase-flow.ts).
 */

/** Én købbar kombination af plan og periode med butikkens pris. */
export type StoreOffer = {
  planTier: StorePlanTier;
  cycle: StoreCycle;
  productId: string;
  basePlanId?: string;
  /** Butikkens lokaliserede pris. */
  displayPrice: string;
  storePackage: PurchasesPackage;
};

export const PLAN_TIERS: readonly StorePlanTier[] = ['privat', 'solo'];

/** Butikken på denne enhed, eller null (web/test uden butik). */
export function storePlatform(os: string = Platform.OS): StorePlatform | null {
  return os === 'ios' || os === 'android' ? os : null;
}

const STORE_SOURCE: Record<StorePlatform, StoreSubscription['source']> = { ios: 'apple', android: 'google' };

/** TimeTracks status (ikke butikkens) for et abonnement, der giver adgang lige nu. */
const LIVE_STATUSES = new Set(['active', 'trialing', 'past_due']);

/**
 * Butikken bag et løbende abonnement, eller null. Serveren sender også `apple`/`google` for et
 * udløbet eller refunderet butikskøb (status `canceled`); det tæller ikke som et abonnement.
 */
export function liveStoreSource(current: StoreSubscription): 'apple' | 'google' | null {
  const source = current.source;
  return (source === 'apple' || source === 'google') && LIVE_STATUSES.has(current.status) ? source : null;
}

/**
 * Abonnementet er købt i den ANDEN butik (fx App Store, men appen kører på Android). Her tæller
 * også status `canceled`: den dækker både et udløbet køb og et, butikken stadig prøver at
 * trække betaling for (billing retry, on hold), og så må kunden ikke kunne betale to steder.
 */
export function isOtherStore(config: StoreBillingConfig, platform: StorePlatform): boolean {
  const source = config.current.source;
  return (source === 'apple' || source === 'google') && source !== STORE_SOURCE[platform];
}

/**
 * Køb vises kun, når serveren tager imod et køb fra kontoen (`canPurchase`), kontoen ikke har
 * et web-abonnement, og et eksisterende butiksabonnement er fra denne butik. Ellers kunne
 * brugeren betale uden at få planen, eller betale to steder.
 */
export function canBuyInApp(config: StoreBillingConfig | undefined, platform: StorePlatform | null): boolean {
  if (!config || !platform || !config.enabled || !config.canPurchase || config.current.source === 'web')
    return false;
  return !isOtherStore(config, platform);
}

const BLOCKED_KEYS: Record<PurchaseBlockedReason, TxKeyPath> = {
  disabled: 'billing.blocked.disabled',
  store_suspended: 'billing.blocked.store_suspended',
  not_owner: 'billing.blocked.not_owner',
  multi_member: 'billing.blocked.multi_member',
  other_organization: 'billing.blocked.other_organization',
  web_subscription: 'billing.account_managed',
};

/** Forklaringen, når serveren ikke tager imod køb fra kontoen. `null`, når køb er muligt. */
export function purchaseBlockedKey(config: StoreBillingConfig): TxKeyPath | null {
  if (config.canPurchase)
    return null;
  const reason = config.purchaseBlockedReason;
  return (reason && BLOCKED_KEYS[reason]) || 'billing.blocked.disabled';
}

export function buildOffers(products: StoreProduct[], platform: StorePlatform, offerings: PurchasesOfferings): StoreOffer[] {
  return products.filter(p => p.platform === platform).flatMap((p) => {
    const offering = offerings.all[p.planTier === 'privat' ? 'default' : 'solo'];
    const pkg = p.cycle === 'monthly' ? offering?.monthly : offering?.annual;
    const id = platform === 'android' ? `${p.productId}:${p.basePlanId}` : p.productId;
    if (!pkg?.product.priceString || pkg.product.identifier !== id)
      return [];
    return [{ ...p, displayPrice: pkg.product.priceString, storePackage: pkg }];
  });
}

export function findOffer(offers: StoreOffer[], planTier: StorePlanTier, cycle: StoreCycle): StoreOffer | undefined {
  return offers.find(o => o.planTier === planTier && o.cycle === cycle);
}

const STORE_ERROR_KEYS: Record<string, TxKeyPath> = {
  20: 'billing.status_pending',
  6: 'billing.errors.already_owned',
  7: 'billing.errors.account_mismatch',
  10: 'billing.errors.network',
  5: 'billing.errors.unavailable',
};

const SERVER_ERROR_KEYS: Record<string, TxKeyPath> = {
  CONFLICT: 'billing.errors.web_subscription',
  FORBIDDEN: 'billing.errors.account_mismatch',
  PRECONDITION_FAILED: 'billing.errors.unavailable',
  INTERNAL_SERVER_ERROR: 'billing.errors.verify_later',
};

function isStoreError(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';
}

/**
 * Oversættelsesnøgle til en fejl fra butikken eller serveren. `null` = vis ingenting
 * (brugeren afbrød selv købet).
 */
export function billingErrorKey(error: unknown): TxKeyPath | null {
  if (isTRPCClientError(error)) {
    const code = error.data?.code;
    if (code && SERVER_ERROR_KEYS[code])
      return SERVER_ERROR_KEYS[code];
    return 'billing.errors.verify_later';
  }
  if (isStoreError(error)) {
    if (error.code === '1')
      return null;
    return STORE_ERROR_KEYS[error.code] ?? 'billing.errors.purchase_failed';
  }
  return 'billing.errors.purchase_failed';
}
