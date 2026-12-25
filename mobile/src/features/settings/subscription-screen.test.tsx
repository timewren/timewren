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
});
