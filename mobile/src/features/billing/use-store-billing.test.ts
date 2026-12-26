import { act, renderHook } from '@testing-library/react-native';
import Purchases from 'react-native-purchases';
import { showMessage } from '~/lib/notify';
import { identify, withAccount } from './purchase-flow';
import { fetchBillingConfig } from './store-billing-api';
import { useStoreBilling } from './use-store-billing';

let mockId = 'owner';
const mockConfig = {
  enabled: true,
  canPurchase: true,
  revenueCatUserId: 'owner',
  products: [],
  current: { source: 'none', status: 'none' },
};
jest.mock('./store-billing-api', () => ({
  useStoreBillingConfig: () => ({ data: mockConfig }),
  fetchBillingConfig: jest.fn(),
  invalidateAfterPurchase: jest.fn(),
}));
jest.mock('./purchase-flow', () => ({
  billingAvailable: true,
  billingUserId: () => mockId,
  identify: jest.fn(),
  withAccount: jest.fn((_id: string, run: () => Promise<boolean>) => run()),
}));
jest.mock('~/features/auth/use-auth-store', () => ({ useAuthStore: { use: { session: jest.fn() }, getState: () => ({}) } }));
jest.mock('~/lib/api', () => ({ isTRPCClientError: () => false }));
jest.mock('~/lib/i18n', () => ({ translate: (key: string) => key }));
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));
jest.mock('@tanstack/react-query', () => ({ useQuery: jest.fn() }));
jest.mock('react-native-purchases', () => ({
  getCustomerInfo: jest.fn(),
  purchasePackage: jest.fn(),
  restorePurchases: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockId = 'owner';
  mockConfig.current = { source: 'none', status: 'none' };
  jest.mocked(fetchBillingConfig).mockResolvedValue(mockConfig as never);
  jest.mocked(Purchases.getCustomerInfo).mockResolvedValue({ activeSubscriptions: [] } as never);
});

it('stopper hvis kontoen skifter mens SDK’et henter kunden', async () => {
  jest.mocked(Purchases.getCustomerInfo).mockImplementationOnce(async () => {
    await Promise.resolve();
    mockId = 'other';
    return { activeSubscriptions: [] } as never;
  });
  const { result } = renderHook(useStoreBilling);
  await act(async () => result.current.buy({ storePackage: {} } as never));
  expect(Purchases.getCustomerInfo).toHaveBeenCalled();
  expect(Purchases.purchasePackage).not.toHaveBeenCalled();
});

it('rydder kun afventende køb når serveren bekræfter det valgte produkt', async () => {
  jest.mocked(Purchases.purchasePackage).mockRejectedValueOnce({ code: '20' });
  const { result, rerender } = renderHook(useStoreBilling);
  await act(async () => result.current.buy({ productId: 'solo', storePackage: {} } as never));
  expect(result.current.pending).toBe(true);
  mockConfig.current = { source: 'apple', status: 'active', productId: 'privat' } as never;
  rerender({});
  expect(result.current.pending).toBe(true);
  mockConfig.current = { source: 'apple', status: 'active', productId: 'solo' } as never;
  rerender({});
  expect(result.current.pending).toBe(false);
});

it('stopper inden betaling, hvis webplanen er blevet aktiv siden skærmen åbnede', async () => {
  jest.mocked(fetchBillingConfig).mockResolvedValueOnce({ ...mockConfig, current: { source: 'web' } } as never);
  const { result } = renderHook(useStoreBilling);
  expect(result.current.buyable).toBe(true);
  await act(async () => result.current.buy({ storePackage: {} } as never));
  expect(fetchBillingConfig).toHaveBeenCalled();
  expect(Purchases.getCustomerInfo).not.toHaveBeenCalled();
  expect(Purchases.purchasePackage).not.toHaveBeenCalled();
});

it('køber den valgte pakke og kan gendanne uden at købe igen', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(fetchBillingConfig).mockResolvedValue(mockConfig as never);
    jest.mocked(Purchases.getCustomerInfo).mockResolvedValue({ activeSubscriptions: [] } as never);
    jest.mocked(Purchases.restorePurchases).mockResolvedValue({ activeSubscriptions: ['solo'] } as never);
    const { result } = renderHook(useStoreBilling);
    const storePackage = { identifier: '$rc_annual' };
    await act(async () => result.current.buy({ storePackage } as never));
    await act(async () => result.current.restore());
    expect(Purchases.purchasePackage).toHaveBeenCalledWith(storePackage, null, null);
    expect(Purchases.purchasePackage).toHaveBeenCalledTimes(1);
    expect(Purchases.restorePurchases).toHaveBeenCalledTimes(1);
  }
  finally {
    jest.useRealTimers();
  }
});

it('forklarer ved gendannelse, at købet hører til en anden konto', async () => {
  jest.mocked(identify).mockRejectedValueOnce({ code: '7' });
  const { result } = renderHook(useStoreBilling);
  await act(async () => result.current.restore());
  expect(identify).toHaveBeenCalledWith('owner');
  expect(withAccount).not.toHaveBeenCalled();
  expect(Purchases.restorePurchases).not.toHaveBeenCalled();
  expect(showMessage).toHaveBeenCalledWith({ message: 'billing.errors.account_mismatch', type: 'danger' });
  expect(result.current.restoring).toBe(false);
});
