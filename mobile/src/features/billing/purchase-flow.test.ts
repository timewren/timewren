import Purchases from 'react-native-purchases';
import { storage } from '~/lib/storage';
import { identify, markInstallation, withAccount } from './purchase-flow';

jest.mock('~/lib/storage', () => {
  const values = new Map<string, boolean>();
  return { storage: { getBoolean: (key: string) => values.get(key), set: (key: string, value: boolean) => values.set(key, value) } };
});
jest.mock('react-native-purchases', () => ({
  configure: jest.fn(),
  logIn: jest.fn(),
  logOut: jest.fn(),
  isAnonymous: jest.fn(async () => false),
  syncPurchasesForResult: jest.fn(),
  isConfigured: jest.fn(async () => true),
}));
jest.mock('~/features/server/server-config', () => ({ getApiUrl: () => 'cloud', brand: { cloudUrl: 'cloud' } }));
jest.mock('env', () => ({ EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_fixture', EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'goog_fixture' }));

it('syncer først efter login, prøver igen ved fejl og holder konti adskilt', async () => {
  jest.mocked(Purchases.syncPurchasesForResult).mockRejectedValueOnce(new Error('offline'));
  await expect(identify('one')).rejects.toThrow('offline');
  await identify('one');
  await identify('one');
  expect(Purchases.logIn).toHaveBeenCalledWith('one');
  expect(Purchases.syncPurchasesForResult).toHaveBeenCalledTimes(2);
  await identify(null);
  expect(Purchases.logOut).toHaveBeenCalledTimes(1);
  await identify('two');
  expect(Purchases.syncPurchasesForResult).toHaveBeenCalledTimes(3);
  const buy = jest.fn();
  await expect(withAccount('one', buy)).rejects.toThrow();
  expect(buy).not.toHaveBeenCalled();
  expect(storage.getBoolean('rc-sync:two')).toBe(true);
});

it('holder kontoen lukket for køb, når butikkens køb hører til en anden konto', async () => {
  jest.mocked(Purchases.syncPurchasesForResult).mockRejectedValueOnce({ code: '7' });
  await expect(identify('three')).rejects.toEqual({ code: '7' });
  expect(storage.getBoolean('rc-sync:three')).toBeUndefined();
  const buy = jest.fn();
  await expect(withAccount('three', buy)).rejects.toThrow();
  expect(buy).not.toHaveBeenCalled();
});

it('bevarer installationssignalet fra før opgraderingen', () => {
  storage.set('IS_FIRST_TIME', false);
  markInstallation();
  storage.set('IS_FIRST_TIME', true);
  markInstallation();
  expect(storage.getBoolean('rc-existing-install')).toBe(true);
});
