import type { PurchasesOfferings } from 'react-native-purchases';
import type { StoreBillingConfig, StoreProduct } from './store-billing-api';
import { TRPCClientError } from '@trpc/client';
import { billingErrorKey, buildOffers, canBuyInApp, findOffer, liveStoreSource, purchaseBlockedKey, storePlatform } from './billing-logic';

jest.mock('~/lib/api', () => {
  const { TRPCClientError: Actual } = jest.requireActual('@trpc/client');
  return { isTRPCClientError: (e: unknown) => e instanceof Actual };
});

const PRODUCTS: StoreProduct[] = [
  { platform: 'ios', productId: 'dk.timetrack.app.privat.monthly', planTier: 'privat', cycle: 'monthly' },
  { platform: 'ios', productId: 'dk.timetrack.app.privat.yearly', planTier: 'privat', cycle: 'yearly' },
  { platform: 'ios', productId: 'dk.timetrack.app.solo.monthly', planTier: 'solo', cycle: 'monthly' },
  { platform: 'android', productId: 'privat', basePlanId: 'monthly', planTier: 'privat', cycle: 'monthly' },
  { platform: 'android', productId: 'privat', basePlanId: 'yearly', planTier: 'privat', cycle: 'yearly' },
  { platform: 'android', productId: 'solo', basePlanId: 'monthly', planTier: 'solo', cycle: 'monthly' },
];

function config(over: Partial<StoreBillingConfig> = {}): StoreBillingConfig {
  return {
    enabled: true,
    accountToken: '0f8fad5b-d9cb-569f-a165-70867728950e',
    products: PRODUCTS,
    current: { source: 'none', planTier: null, status: 'none', currentPeriodEnd: null, cancelAtPeriodEnd: false, productId: null },
    canPurchase: true,
    purchaseBlockedReason: null,
    ...over,
  };
}

function trpcError(code: string) {
  return TRPCClientError.from({ error: { message: code, code: -32000, data: { code, httpStatus: 400, path: 'storeBilling.verifyApple' } } } as never);
}

describe('billing-logic', () => {
  it('viser kun køb, når serveren har slået det til og kontoen ikke har web-abonnement', () => {
    expect(canBuyInApp(undefined, 'ios')).toBe(false);
    expect(canBuyInApp(config(), 'ios')).toBe(true);
    expect(canBuyInApp(config(), null)).toBe(false);
    expect(canBuyInApp(config({ enabled: false }), 'ios')).toBe(false);
    expect(canBuyInApp(config({ current: { ...config().current, source: 'web', planTier: 'team' } }), 'ios')).toBe(false);
    expect(canBuyInApp(config({ current: { ...config().current, source: 'apple', planTier: 'privat' } }), 'ios')).toBe(true);
  });

  it('sælger ikke på Android til en konto med App Store-abonnement (og omvendt)', () => {
    const apple = config({ current: { ...config().current, source: 'apple', planTier: 'privat', status: 'active' } });
    const google = config({ current: { ...config().current, source: 'google', planTier: 'solo', status: 'active' } });
    expect(canBuyInApp(apple, 'android')).toBe(false);
    expect(canBuyInApp(google, 'ios')).toBe(false);
    expect(canBuyInApp(google, 'android')).toBe(true);
  });

  it('kender kun iOS og Android som butikker', () => {
    expect(storePlatform('ios')).toBe('ios');
    expect(storePlatform('android')).toBe('android');
    expect(storePlatform('web')).toBeNull();
  });

  it('matcher plan, periode og baseplan med lokaliseret butikspris', () => {
    const offerings = { all: { default: {
      monthly: { product: { identifier: 'dk.timetrack.app.privat.monthly', priceString: 'local' } },
      annual: { product: { identifier: 'privat:yearly', priceString: 'annual' } },
    }, solo: { monthly: { product: { identifier: 'privat:monthly', priceString: 'wrong' } } } } } as unknown as PurchasesOfferings;
    const offers = buildOffers(PRODUCTS, 'android', offerings);
    expect(offers).toHaveLength(1);
    expect(findOffer(offers, 'privat', 'yearly')?.displayPrice).toBe('annual');
    expect(buildOffers(PRODUCTS, 'ios', offerings)[0].displayPrice).toBe('local');
  });

  it('oversætter serverens fejlkoder', () => {
    expect(billingErrorKey(trpcError('CONFLICT'))).toBe('billing.errors.web_subscription');
    expect(billingErrorKey(trpcError('FORBIDDEN'))).toBe('billing.errors.account_mismatch');
    expect(billingErrorKey(trpcError('PRECONDITION_FAILED'))).toBe('billing.errors.unavailable');
    expect(billingErrorKey(trpcError('INTERNAL_SERVER_ERROR'))).toBe('billing.errors.verify_later');
  });

  it('oversætter butikkens fejl og tier ved afbrudt køb', () => {
    expect(billingErrorKey({ code: '1', message: '' })).toBeNull();
    expect(billingErrorKey({ code: '20', message: '' })).toBe('billing.status_pending');
    expect(billingErrorKey({ code: '6', message: '' })).toBe('billing.errors.already_owned');
    expect(billingErrorKey({ code: '7', message: '' })).toBe('billing.errors.account_mismatch');
    expect(billingErrorKey({ code: '10', message: '' })).toBe('billing.errors.network');
    expect(billingErrorKey({ code: 'noget-nyt', message: '' })).toBe('billing.errors.purchase_failed');
    expect(billingErrorKey(new Error('x'))).toBe('billing.errors.purchase_failed');
  });
});

describe('billing-logic: hvornår køb vises', () => {
  it('viser ingen køb, når serveren ikke tager imod køb fra kontoen', () => {
    expect(canBuyInApp(config({ canPurchase: false, purchaseBlockedReason: 'not_owner' }), 'ios')).toBe(false);
    expect(canBuyInApp(config({ canPurchase: false, purchaseBlockedReason: 'multi_member' }), 'android')).toBe(false);
    const ownApple = config({ canPurchase: false, purchaseBlockedReason: 'other_organization', current: { ...config().current, source: 'apple', planTier: 'privat' } });
    expect(canBuyInApp(ownApple, 'ios')).toBe(false);
  });

  it('forklarer hver årsag til, at køb ikke er muligt', () => {
    expect(purchaseBlockedKey(config())).toBeNull();
    expect(purchaseBlockedKey(config({ enabled: false, canPurchase: false, purchaseBlockedReason: 'disabled' }))).toBe('billing.blocked.disabled');
    expect(purchaseBlockedKey(config({ canPurchase: false, purchaseBlockedReason: 'not_owner' }))).toBe('billing.blocked.not_owner');
    expect(purchaseBlockedKey(config({ canPurchase: false, purchaseBlockedReason: 'multi_member' }))).toBe('billing.blocked.multi_member');
    expect(purchaseBlockedKey(config({ canPurchase: false, purchaseBlockedReason: 'other_organization' }))).toBe('billing.blocked.other_organization');
    expect(purchaseBlockedKey(config({ canPurchase: false, purchaseBlockedReason: 'web_subscription' }))).toBe('billing.account_managed');
    // En årsag appen ikke kender endnu, eller ingen årsag: stadig en forklaring.
    expect(purchaseBlockedKey(config({ canPurchase: false, purchaseBlockedReason: 'ny_aarsag' as never }))).toBe('billing.blocked.disabled');
    expect(purchaseBlockedKey(config({ canPurchase: false, purchaseBlockedReason: null }))).toBe('billing.blocked.disabled');
  });

  it('et butiksabonnement med status canceled spærrer stadig i den anden butik (billing retry ligner udløbet)', () => {
    const expired = config({ current: { ...config().current, source: 'apple', planTier: 'privat', status: 'canceled' } });
    expect(liveStoreSource(expired.current)).toBeNull();
    expect(canBuyInApp(expired, 'android')).toBe(false);
    expect(canBuyInApp(expired, 'ios')).toBe(true);
    expect(liveStoreSource({ ...expired.current, status: 'active' })).toBe('apple');
    expect(liveStoreSource({ ...expired.current, source: 'google', status: 'trialing' })).toBe('google');
  });
});
