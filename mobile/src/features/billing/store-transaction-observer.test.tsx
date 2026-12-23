import { render } from '@testing-library/react-native';
import * as React from 'react';
import Purchases from 'react-native-purchases';
import { billingAvailable } from './purchase-flow';
import { StoreTransactionObserver } from './store-transaction-observer';

jest.mock('env', () => ({}));
jest.mock('~/features/server/server-config', () => ({ getApiUrl: () => 'cloud', brand: { cloudUrl: 'cloud' } }));
jest.mock('~/features/auth/use-auth-store', () => ({
  useAuthStore: { use: { status: () => 'signIn', session: () => ({ user: { id: 'existing' } }) } },
}));
jest.mock('./store-billing-api', () => ({ invalidateAfterPurchase: jest.fn() }));
jest.mock('react-native-purchases', () => ({
  configure: jest.fn(),
  addCustomerInfoUpdateListener: jest.fn(),
  logIn: jest.fn(),
}));

it('starter uden butik og uden at sende konto-id, når nøglen mangler', () => {
  render(<StoreTransactionObserver />);
  expect(billingAvailable).toBe(false);
  expect(Purchases.configure).not.toHaveBeenCalled();
  expect(Purchases.logIn).not.toHaveBeenCalled();
  expect(Purchases.addCustomerInfoUpdateListener).not.toHaveBeenCalled();
});
