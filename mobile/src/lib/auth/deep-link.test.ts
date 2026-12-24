import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { hydrateAuth } from '~/features/auth/use-auth-store';
import { showMessage } from '~/lib/notify';
import { storage } from '~/lib/storage';

import { handleAuthDeepLink, subscribeAuthDeepLinks } from './deep-link';
import { clearExpectedAuthLink, expectAuthLink } from './expected-link';

jest.mock('~/lib/storage', () => {
  const values = new Map<string, string>();
  return {
    storage: {
      getString: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
      remove: (key: string) => values.delete(key),
      clearAll: () => values.clear(),
    },
  };
});
jest.mock('expo-linking', () => ({ addEventListener: jest.fn(), getInitialURL: jest.fn() }));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, text: string) => `hash-${text.length}-${text.at(-1)}`,
}));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));
jest.mock('~/features/auth/use-auth-store', () => ({ hydrateAuth: jest.fn() }));
jest.mock('~/features/server/server-config', () => ({ isTimeWren: false }));
jest.mock('~/lib/i18n', () => ({ translate: (key: string) => key }));
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));

const url = 'timetrack://auth?cookie=test';
const remove = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  storage.clearAll();
  expectAuthLink();
  // Unsubscribe only uses remove from the native subscription.
  jest.mocked(Linking.addEventListener).mockReturnValue({ remove } as unknown as ReturnType<typeof Linking.addEventListener>);
});

it('fortsætter efter fejl ved opslag af startlinket', async () => {
  jest.mocked(Linking.getInitialURL).mockRejectedValue(new Error('Linking unavailable'));

  const unsubscribe = subscribeAuthDeepLinks();
  await new Promise(resolve => setImmediate(resolve));

  expect(hydrateAuth).not.toHaveBeenCalled();
  unsubscribe();
  expect(remove).toHaveBeenCalledTimes(1);
});

it('håndterer en fejl under behandling af et modtaget auth-link', async () => {
  jest.mocked(Linking.getInitialURL).mockResolvedValue(null);
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
  jest.mocked(SecureStore.setItemAsync).mockRejectedValue(new Error('SecureStore unavailable'));

  const unsubscribe = subscribeAuthDeepLinks();
  const listener = jest.mocked(Linking.addEventListener).mock.calls[0][1];
  listener({ url });
  await new Promise(resolve => setImmediate(resolve));

  expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
  expect(hydrateAuth).not.toHaveBeenCalled();
  unsubscribe();
});

describe('et link, brugeren ikke selv har bedt om', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('skifter ikke konto', async () => {
    clearExpectedAuthLink();

    await expect(handleAuthDeepLink(url)).resolves.toBe(false);

    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(hydrateAuth).not.toHaveBeenCalled();
  });

  it('fortæller brugeren, at linket ikke blev brugt, også når linket starter appen', async () => {
    clearExpectedAuthLink();
    jest.mocked(Linking.getInitialURL).mockResolvedValue(url);

    subscribeAuthDeepLinks();
    await new Promise(resolve => setImmediate(resolve));

    expect(showMessage).toHaveBeenCalledTimes(1);
    expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth.link_ignored', type: 'warning' }));
  });

  it('giver ingen besked om links, der ikke er login-links', async () => {
    clearExpectedAuthLink();

    await handleAuthDeepLink('timetrack://entries/new');
    await handleAuthDeepLink(null);

    expect(showMessage).not.toHaveBeenCalled();
  });

  it('afvises også, når det ventede link for længst er udløbet', async () => {
    jest.useFakeTimers({ now: Date.now() + 73 * 60 * 60_000 });

    await expect(handleAuthDeepLink(url)).resolves.toBe(false);

    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('logger ind med en bekræftelsesmail, der først åbnes på tredjedagen', async () => {
    jest.useFakeTimers({ now: Date.now() + 71 * 60 * 60_000 });

    await expect(handleAuthDeepLink(url)).resolves.toBe(true);

    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
  });

  it('logger ind med det link, brugeren selv har bedt om', async () => {
    await expect(handleAuthDeepLink(url)).resolves.toBe(true);

    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(hydrateAuth).toHaveBeenCalledTimes(1);
    expect(showMessage).not.toHaveBeenCalled();
  });
});

describe('et startlink, som Android leverer igen', () => {
  /** Som en ny start af appen, hvor `getInitialURL` stadig giver linket fra aktivitetens intent. */
  async function start(initialUrl: string) {
    jest.mocked(Linking.getInitialURL).mockResolvedValue(initialUrl);
    subscribeAuthDeepLinks()();
    await new Promise(resolve => setImmediate(resolve));
  }

  it('giver ingen advarsel, når linket allerede har logget brugeren ind', async () => {
    await start(url);
    clearExpectedAuthLink(); // `setSession` gør det efter login.
    await start(url);

    expect(hydrateAuth).toHaveBeenCalledTimes(1);
    expect(showMessage).not.toHaveBeenCalled();
  });

  it('bruges ikke igen, når brugeren venter på et nyt link', async () => {
    await start(url);
    expectAuthLink();
    await start(url);

    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
  });

  it('advarer kun én gang om et ignoreret link', async () => {
    clearExpectedAuthLink();
    await start(url);
    await start(url);

    expect(showMessage).toHaveBeenCalledTimes(1);
  });

  it('prøves igen, når første forsøg fejlede', async () => {
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('SecureStore unavailable'));
    await start(url);
    await start(url);

    expect(hydrateAuth).toHaveBeenCalledTimes(1);
  });

  it('advarer stadig om et andet link, og når brugeren selv trykker på det samme igen', async () => {
    await start(url);
    clearExpectedAuthLink();
    await start(`${url}2`);
    expect(showMessage).toHaveBeenCalledTimes(1);

    jest.mocked(Linking.addEventListener).mock.calls[0][1]({ url: `${url}2` });
    await new Promise(resolve => setImmediate(resolve));
    expect(showMessage).toHaveBeenCalledTimes(2);
  });

  it('gemmer ikke selve linket, som bærer sessionscookien', async () => {
    const set = jest.spyOn(storage, 'set');
    await start(url);

    expect(set).toHaveBeenCalled();
    expect(JSON.stringify(set.mock.calls)).not.toContain('cookie=');
    set.mockRestore();
  });
});
