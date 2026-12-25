import * as React from 'react';
import { translate } from '~/lib/i18n';
import { cleanup, render, screen } from '~/lib/test-utils';
import { SubscriptionScreen } from './subscription-screen';

const mockDetails: { current: Record<string, unknown> } = { current: {} };

jest.mock('~/features/billing/store-subscription-section', () => ({ StoreSubscriptionSection: () => null }));
jest.mock('~/lib/api', () => ({
  errorMessage: () => 'fejl',
  trpc: {
    subscription: {
      getDetails: { useQuery: () => mockDetails.current },
      getUsageStats: { useQuery: () => ({ data: undefined, isLoading: false, isError: false }) },
    },
  },
}));

const none = () => screen.queryByText(translate('settings.subscription.none'));
const offline = () => screen.queryByText(translate('billing.errors.network'));

describe('abonnementsskærmen', () => {
  afterEach(cleanup);

  it.each(['paused', 'idle'])('påstår ikke, at abonnementet mangler, når serveren ikke har svaret (%s)', (fetchStatus) => {
    mockDetails.current = { data: undefined, isLoading: false, isError: false, fetchStatus };
    render(<SubscriptionScreen />);
    expect(offline()).not.toBeNull();
    expect(none()).toBeNull();
  });

  it('siger, at der ikke er et abonnement, når serveren har svaret det', () => {
    mockDetails.current = { data: null, isLoading: false, isError: false, fetchStatus: 'idle' };
    render(<SubscriptionScreen />);
    expect(none()).not.toBeNull();
    expect(offline()).toBeNull();
  });

  const given = (over: Record<string, unknown>) => {
    mockDetails.current = {
      data: { status: 'active', isFree: false, planTier: 'solo', planName: 'Fra serveren', displayPrice: '79 kr/md.', storeManaged: false, includedSeats: 1, ...over },
      isLoading: false,
      isError: false,
    };
    render(<SubscriptionScreen />);
  };

  const plan = (name: string) => screen.queryByLabelText(`${translate('settings.subscription.plan')}, ${name}`);
  const price = () => screen.queryByLabelText(new RegExp(`^${translate('settings.subscription.price')}, `));

  it.each(['privat', 'solo'] as const)('viser planen %s med samme navn som i købet', (planTier) => {
    given({ planTier });
    expect(plan(translate(`billing.plans.${planTier}.title`))).toBeOnTheScreen();
    expect(price()).toBeOnTheScreen();
  });

  it('viser serverens navn til planer, der ikke sælges i appen', () => {
    given({ planTier: 'team' });
    expect(plan('Fra serveren')).toBeOnTheScreen();
  });

  it('viser Gratis på appens sprog og uden pris, også efter en udløbet plan', () => {
    given({ status: 'free', isFree: true, planTier: 'solo', displayPrice: '0 kr/md.' });
    expect(plan(translate('settings.subscription.status_free'))).toBeOnTheScreen();
    expect(price()).toBeNull();
  });
});
