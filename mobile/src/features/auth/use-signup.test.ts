import { act, renderHook } from '@testing-library/react-native';
import { authClient } from '~/lib/auth/client';
import { clearExpectedAuthLink, isAuthLinkExpected } from '~/lib/auth/expected-link';
import { useSignup } from './use-signup';

jest.mock('~/lib/storage', () => {
  const values = new Map<string, string>();
  return {
    storage: {
      getString: (key: string) => values.get(key),
      set: (key: string, value: string) => values.set(key, value),
      remove: (key: string) => values.delete(key),
    },
  };
});
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: jest.fn() }) }));
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));
jest.mock('./use-auth-store', () => ({ setSession: jest.fn() }));
jest.mock('~/lib/auth/apple', () => ({ signInWithApple: jest.fn(), isAppleCancel: () => false }));

describe('useSignup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearExpectedAuthLink();
  });

  // Uden markøren afviser appen linket i bekræftelsesmailen, og den nye bruger
  // bliver ikke logget ind.
  it('venter på bekræftelsesmailens link efter oprettelse med e-mail', async () => {
    const { result } = renderHook(() => useSignup());
    expect(isAuthLinkExpected()).toBe(false);

    await act(() => result.current.signUpWithEmail());

    expect(authClient.signUp.email).toHaveBeenCalledTimes(1);
    expect(result.current.sent).toBe(true);
    expect(isAuthLinkExpected()).toBe(true);
  });

  it.each(['google', 'microsoft'] as const)('venter på et link, før oprettelse med %s åbner browseren', async (provider) => {
    const start = jest.mocked(provider === 'microsoft' ? authClient.signIn.oauth2 : authClient.signIn.social);
    let expectedAtStart = false;
    start.mockImplementationOnce((async () => {
      expectedAtStart = isAuthLinkExpected();
      return { error: null };
    }) as never);
    const { result } = renderHook(() => useSignup());

    await act(() => result.current.signUpSocial(provider));

    expect(start).toHaveBeenCalledTimes(1);
    expect(expectedAtStart).toBe(true);
  });
});
