import type * as Client from './client';
import * as SecureStore from 'expo-secure-store';

jest.mock('expo-secure-store', () => ({ isAvailableAsync: jest.fn() }));
jest.mock('better-auth/react', () => ({ createAuthClient: () => ({ getCookie: jest.fn() }) }));
jest.mock('better-auth/client/plugins', () => ({
  magicLinkClient: jest.fn(),
  organizationClient: jest.fn(),
  twoFactorClient: jest.fn(),
}));

const { authClient, authHeaders } = jest.requireActual<typeof Client>('./client.ts');

it('udelader Cookie uden native SecureStore og bevarer reelle læsefejl', async () => {
  jest.mocked(SecureStore.isAvailableAsync).mockResolvedValue(false);
  await expect(authHeaders()).resolves.toEqual({});
  expect(authClient.getCookie).not.toHaveBeenCalled();
  jest.mocked(SecureStore.isAvailableAsync).mockResolvedValue(true);
  jest.mocked(authClient.getCookie).mockResolvedValueOnce('session=test').mockRejectedValueOnce(new Error('locked'));
  await expect(authHeaders()).resolves.toEqual({ Cookie: 'session=test' });
  await expect(authHeaders()).rejects.toThrow('locked');
});

it('starter uden registreret ExpoSecureStore og sender ingen cookie', async () => {
  jest.resetModules();
  jest.doMock('expo-secure-store', () => {
    throw new Error('Cannot find native module \'ExpoSecureStore\'');
  });
  await jest.isolateModulesAsync(async () => {
    const client = jest.requireActual<typeof Client>('./client.ts');
    await expect(client.authHeaders()).resolves.toEqual({});
    expect(client.authClient.getCookie).not.toHaveBeenCalled();
  });
});
