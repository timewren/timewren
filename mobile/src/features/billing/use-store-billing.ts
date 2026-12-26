import type { StoreOffer } from './billing-logic';
import type { StoreBillingConfig, StorePlatform } from './store-billing-api';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { Linking } from 'react-native';
import Purchases from 'react-native-purchases';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';
import { billingErrorKey, buildOffers, canBuyInApp, liveStoreSource, storePlatform } from './billing-logic';
import { billingAvailable, billingUserId, identify, withAccount } from './purchase-flow';
import { fetchBillingConfig, invalidateAfterPurchase, useStoreBillingConfig } from './store-billing-api';

const links = {
  apple: 'https://apps.apple.com/account/subscriptions',
  google: 'https://play.google.com/store/account/subscriptions',
};

export async function openSubscriptionStore(source: 'apple' | 'google') {
  await Linking.openURL(links[source]).catch(() => {});
}

async function checkout(id: string, platform: StorePlatform, offer?: StoreOffer) {
  const config: StoreBillingConfig = await fetchBillingConfig();
  if (config.revenueCatUserId !== id || !canBuyInApp(config, platform) || billingUserId(useAuthStore.getState().session) !== id)
    throw new Error('Billing eligibility changed');
  if (!offer) {
    const info = await Purchases.restorePurchases();
    return info.activeSubscriptions.length > 0;
  }
  const current = config.current;
  const previous = liveStoreSource(current);
  const info = await Purchases.getCustomerInfo();
  // A webhook may still be in flight. Never start a second subscription.
  if (!previous && info.activeSubscriptions.length)
    throw new Error('Awaiting store confirmation');
  if (previous === 'google' && !current.productId)
    throw new Error('Missing replacement product');
  if (billingUserId(useAuthStore.getState().session) !== id)
    throw new Error('Account changed');
  await Purchases.purchasePackage(offer.storePackage, null, previous === 'google' ? { oldProductIdentifier: current.productId! } : null);
  return true;
}

function refreshAfterWebhook(id: string) {
  for (const delay of [0, 2500, 10000, 30000]) {
    setTimeout(() => {
      if (billingUserId(useAuthStore.getState().session) === id)
        void invalidateAfterPurchase();
    }, delay);
  }
}

export function useStoreBilling() {
  const id = billingUserId(useAuthStore.use.session());
  const platform = storePlatform();
  const config = useStoreBillingConfig(!!id);
  const data = config.data;
  const buyable = !!id && billingAvailable && data?.revenueCatUserId === id && canBuyInApp(data, platform);
  const offers = useQuery({
    queryKey: [['storeBilling', 'offers'], { id, platform, products: data?.products }],
    queryFn: async () => {
      if (!id || billingUserId(useAuthStore.getState().session) !== id)
        throw new Error('Account changed');
      await identify(id);
      return withAccount(id, async () => buildOffers(data!.products, platform!, await Purchases.getOfferings()));
    },
    enabled: buyable,
    staleTime: 30 * 60 * 1000,
  });
  const busyRef = React.useRef(false);
  const [action, setAction] = React.useState<'buy' | 'restore' | null>(null);
  const [waiting, setWaiting] = React.useState<{ id: string; productId: string; previousEnd?: string | null } | null>(null);
  const subscription = data?.current;
  const confirmed = waiting && data?.revenueCatUserId === waiting.id && subscription
    && liveStoreSource(subscription) && subscription.productId === waiting.productId
    && (waiting.previousEnd === undefined || subscription.currentPeriodEnd !== waiting.previousEnd);
  if (waiting && (waiting.id !== id || confirmed))
    setWaiting(null);
  const pending = !!waiting && waiting.id === id && !confirmed;

  async function run(offer?: StoreOffer) {
    if (!id || !platform || !buyable || busyRef.current)
      return;
    busyRef.current = true;
    setAction(offer ? 'buy' : 'restore');
    setWaiting(null);
    try {
      // withAccount skjuler butikkens fejl, hvis login eller sync ikke er lykkedes endnu.
      await identify(id);
      const found = await withAccount(id, () => checkout(id, platform, offer));
      refreshAfterWebhook(id);
      const key = offer ? 'billing.purchase_done' : found ? 'billing.restore_done' : 'billing.restore_none';
      showMessage({ message: translate(key), type: found ? 'success' : 'info' });
    }
    catch (error) {
      void invalidateAfterPurchase();
      const key = billingErrorKey(error);
      if (key === 'billing.status_pending' && offer) {
        const current = data?.current;
        const previousEnd = current && liveStoreSource(current) && current.productId === offer.productId ? current.currentPeriodEnd : undefined;
        setWaiting({ id, productId: offer.productId, previousEnd });
      }
      if (key)
        showMessage({ message: translate(key), type: key === 'billing.status_pending' ? 'info' : 'danger' });
    }
    finally {
      busyRef.current = false;
      setAction(null);
    }
  }

  const manage = () => void openSubscriptionStore(platform === 'ios' ? 'apple' : 'google');
  return { config, platform, buyable, offers, purchasing: action === 'buy', pending, restoring: action === 'restore', buy: run, restore: () => run(), manage };
}
