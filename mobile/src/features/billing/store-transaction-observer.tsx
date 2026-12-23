import * as React from 'react';
import { AppState } from 'react-native';
import Purchases from 'react-native-purchases';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { billingAvailable, billingUserId, identify, markInstallation } from './purchase-flow';
import { invalidateAfterPurchase } from './store-billing-api';

export function StoreTransactionObserver() {
  const status = useAuthStore.use.status();
  const id = billingUserId(useAuthStore.use.session());
  React.useEffect(() => {
    markInstallation();
    if (!billingAvailable || status === 'idle')
      return;
    if (!id || status !== 'signIn') {
      void identify(null).catch(() => {});
      return;
    }
    let disposed = false;
    const refresh = () => {
      if (!disposed)
        void invalidateAfterPurchase();
    };
    const connect = () => identify(id).then(refresh).catch(() => {});
    void connect();
    Purchases.addCustomerInfoUpdateListener(refresh);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active')
        void connect();
    });
    return () => {
      disposed = true;
      listener.remove();
      Purchases.removeCustomerInfoUpdateListener(refresh);
    };
  }, [status, id]);
  return null;
}
