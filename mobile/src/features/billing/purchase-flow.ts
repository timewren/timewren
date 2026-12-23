import Env from 'env';
import { Platform } from 'react-native';
import Purchases from 'react-native-purchases';
import { brand, getApiUrl } from '~/features/server/server-config';
import { storage } from '~/lib/storage';

const key = Platform.select({
  ios: Env.EXPO_PUBLIC_REVENUECAT_IOS_KEY,
  android: Env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY,
});
export const billingAvailable = !!key && getApiUrl().replace(/\/$/, '') === brand.cloudUrl;

let account: string | null = null;
let queue: Promise<void> = Promise.resolve();

// Purchases is a singleton. Never change identity during a native purchase or restore.
function serial<T>(run: () => Promise<T>) {
  const result = queue.then(run);
  queue = result.then(() => {}, () => {});
  return result;
}

export function identify(userId: string | null) {
  return serial(async () => {
    if (!billingAvailable || !key)
      return;
    if (!userId) {
      account = null;
      if (await Purchases.isConfigured() && !await Purchases.isAnonymous())
        await Purchases.logOut();
      return;
    }
    if (account !== userId) {
      account = null;
      if (!await Purchases.isConfigured())
        Purchases.configure({ apiKey: key, appUserID: userId });
      await Purchases.logIn(userId);
      account = userId;
    }
    const marker = `rc-sync:${userId}`;
    if (!storage.getBoolean(marker)) {
      await Purchases.syncPurchasesForResult();
      storage.set(marker, true);
    }
  });
}

export function withAccount<T>(id: string, run: () => Promise<T>) {
  return serial(async () => {
    if (!billingAvailable || !id || account !== id || !storage.getBoolean(`rc-sync:${id}`))
      throw new Error('RevenueCat account unavailable');
    return run();
  });
}

export function markInstallation() {
  if (storage.getBoolean('rc-existing-install') === undefined)
    storage.set('rc-existing-install', storage.getBoolean('IS_FIRST_TIME') === false);
}

export function billingUserId(session: { user?: { id?: string } } | null) {
  return session?.user?.id;
}
