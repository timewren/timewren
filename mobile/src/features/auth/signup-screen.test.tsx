import * as React from 'react';
import { translate } from '~/lib/i18n';
import { cleanup, render, screen } from '~/lib/test-utils';
import { SignupScreen } from './signup-screen';

const mockBilling = { enabled: undefined as boolean | undefined, store: undefined as boolean | undefined, timeWren: false };
const mockStoreConfig = jest.fn((_active: boolean) => ({ data: mockBilling.store === undefined ? undefined : { enabled: mockBilling.store } }));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
  Redirect: () => null,
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
jest.mock('./use-auth-store', () => ({
  setSession: jest.fn(),
  useAuthStore: { use: { status: () => 'signOut' } },
}));
jest.mock('~/features/server/server-config', () => Object.defineProperty(
  { ...jest.requireActual('~/features/server/server-config') },
  'isTimeWren',
  { get: () => mockBilling?.timeWren ?? false }, // signup-screen læser den ved import, før mockBilling findes
));
jest.mock('~/features/server/server-selector', () => ({ ServerSelector: () => null }));
jest.mock('./social-providers', () => ({ useSocialProviders: () => [] }));
jest.mock('./components/apple-button', () => ({ AppleSignInButton: () => null }));
jest.mock('~/lib/auth/apple', () => ({ signInWithApple: jest.fn(), isAppleCancel: () => false }));
jest.mock('~/lib/api', () => ({
  trpc: {
    subscription: {
      billingEnabled: {
        useQuery: () => ({ data: mockBilling.enabled === undefined ? undefined : { enabled: mockBilling.enabled } }),
      },
    },
  },
}));
jest.mock('~/features/billing/store-billing-api', () => ({
  useStoreBillingConfig: (active: boolean) => mockStoreConfig(active),
}));

const subtitle = () => screen.getByTestId('signup-subtitle').props.children;

describe('opret konto: prøveperiode', () => {
  afterEach(() => {
    cleanup();
    Object.assign(mockBilling, { enabled: undefined, store: undefined, timeWren: false });
    mockStoreConfig.mockClear();
  });

  it('lover 30 dages prøveperiode, når serveren tager betaling (TimeTrack)', () => {
    mockBilling.enabled = true;
    render(<SignupScreen />);
    expect(subtitle()).toBe(translate('auth.signup.subtitle'));
  });

  it('viser den neutrale tekst, når serveren ikke tager betaling (selvhost)', () => {
    mockBilling.enabled = false;
    render(<SignupScreen />);
    expect(subtitle()).toBe(translate('auth.signup.subtitle_neutral'));
  });

  it('viser den neutrale tekst, mens serverens svar mangler', () => {
    render(<SignupScreen />);
    expect(subtitle()).toBe(translate('auth.signup.subtitle_neutral'));
  });

  it('lover ingen prøveperiode i TimeWren før login, heller ikke når serveren tager betaling', () => {
    mockBilling.timeWren = true;
    mockBilling.enabled = true;
    render(<SignupScreen />);
    expect(subtitle()).toBe(translate('auth.signup.subtitle_neutral'));
    // storeBilling.config kræver login og må ikke kaldes fra opret konto.
    expect(mockStoreConfig).toHaveBeenCalledWith(false);
  });
});
