import * as React from 'react';
import { translate } from '~/lib/i18n';
import { cleanup, fireEvent, render, screen } from '~/lib/test-utils';
import { SetupScreen } from './setup-screen';

const mockBilling = { enabled: undefined as boolean | undefined, store: undefined as boolean | undefined, timeWren: false };
const mockStoreConfig = jest.fn((_active: boolean) => ({ data: mockBilling.store === undefined ? undefined : { enabled: mockBilling.store } }));

jest.mock('expo-router', () => ({ useRouter: () => ({ replace: jest.fn() }) }));
jest.mock('~/features/server/server-config', () => Object.defineProperty(
  { ...jest.requireActual('~/features/server/server-config') },
  'isTimeWren',
  { get: () => mockBilling?.timeWren ?? false },
));
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));
jest.mock('~/lib/api', () => {
  const mockMutation = () => ({ useMutation: () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false }) });
  return {
    errorMessage: () => '',
    useInvalidateDirectory: () => jest.fn(),
    trpc: {
      useUtils: () => ({ subscription: { invalidate: jest.fn() } }),
      subscription: {
        getDetails: { useQuery: () => ({ data: null, isLoading: false }) },
        billingEnabled: {
          useQuery: () => ({ data: mockBilling.enabled === undefined ? undefined : { enabled: mockBilling.enabled } }),
        },
      },
      clients: { create: mockMutation() },
      integrations: { cvrLookup: mockMutation() },
      onboarding: {
        createSubscription: mockMutation(),
        saveCompanyProfile: mockMutation(),
        complete: mockMutation(),
        updateStep: mockMutation(),
      },
    },
  };
});
jest.mock('~/features/billing/store-billing-api', () => ({
  useStoreBillingConfig: (active: boolean) => mockStoreConfig(active),
}));

const shows = (key: 'setup.start.body' | 'setup.start.body_neutral') => screen.queryByText(translate(key)) !== null;

describe('opsætning: prøveperiode', () => {
  afterEach(() => {
    cleanup();
    Object.assign(mockBilling, { enabled: undefined, store: undefined, timeWren: false });
    mockStoreConfig.mockClear();
  });

  it('nævner 30 dages prøveperiode, når serveren tager betaling (TimeTrack)', () => {
    mockBilling.enabled = true;
    render(<SetupScreen />);
    expect(shows('setup.start.body')).toBe(true);
    expect(shows('setup.start.body_neutral')).toBe(false);
  });

  it('viser den neutrale tekst, når serveren ikke tager betaling (selvhost)', () => {
    mockBilling.enabled = false;
    render(<SetupScreen />);
    expect(shows('setup.start.body_neutral')).toBe(true);
    expect(shows('setup.start.body')).toBe(false);
  });

  it('viser i TimeWren den neutrale tekst, når butikskøb ikke er bekræftet', () => {
    mockBilling.timeWren = true;
    mockBilling.enabled = true;
    mockBilling.store = false;
    render(<SetupScreen />);
    expect(shows('setup.start.body_neutral')).toBe(true);
    expect(mockStoreConfig).toHaveBeenCalledWith(true);
  });

  it('nævner i TimeWren prøveperioden, når butikskøb er bekræftet', () => {
    mockBilling.timeWren = true;
    mockBilling.enabled = true;
    mockBilling.store = true;
    render(<SetupScreen />);
    expect(shows('setup.start.body')).toBe(true);
  });
});

it('lover ikke en aktiv prøveperiode på sidste trin, når serveren ikke tager betaling', async () => {
  Object.assign(mockBilling, { enabled: false, store: undefined, timeWren: false });
  render(<SetupScreen />);
  fireEvent.press(screen.getByTestId('setup-start'));
  fireEvent.press(await screen.findByTestId('setup-company-skip'));
  fireEvent.press(await screen.findByTestId('setup-client-skip'));
  expect(await screen.findByTestId('setup-finish')).toBeTruthy();
  expect(screen.getByText(translate('setup.done.body'))).toBeTruthy();
  expect(screen.queryByText(/prøveperiode|trial/i)).toBeNull();
});
