import type { RouterInputs } from '~/api/app-router';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '~/lib/api';
import { queryClient } from '~/lib/api/provider';

export type StorePlatform = 'ios' | 'android';
export type StorePlanTier = 'privat' | 'solo';
export type StoreCycle = 'monthly' | 'yearly';

export type StoreProduct = {
  platform: StorePlatform;
  productId: string;
  basePlanId?: string;
  planTier: StorePlanTier;
  cycle: StoreCycle;
};

/**
 * Kontoens abonnement set fra serveren. `source` er `web` kun ved et løbende abonnement fra
 * websitet. `status` er TimeTracks status (`active`/`canceled`/`trialing`/`free`/`none`), ikke
 * butikkens. `productId` er butikkens produkt-id: på iOS `dk.timetrack.app.privat.monthly`, på
 * Android kun `privat`/`solo` uden basisplan.
 */
export type StoreSubscription = {
  source: 'apple' | 'google' | 'web' | 'none';
  planTier: string | null;
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  productId: string | null;
};

/** Hvorfor kontoen ikke kan købe i appen. `null`, når `canPurchase` er true. */
export type PurchaseBlockedReason = 'disabled' | 'not_owner' | 'multi_member' | 'web_subscription' | 'other_organization' | 'store_suspended';

export type StoreBillingConfig = {
  revenueCatUserId?: string | null;
  enabled: boolean;
  accountToken: string;
  products: StoreProduct[];
  current: StoreSubscription;
  /** Serveren tager imod et køb fra kontoen. Er den false, vises ingen købsknapper. */
  canPurchase: boolean;
  purchaseBlockedReason: PurchaseBlockedReason | null;
};

// Additive input while CI still shares the router types from the previous web release.
export function fetchBillingConfig(): Promise<StoreBillingConfig> {
  type Input = RouterInputs['storeBilling']['config'];
  type Result = StoreBillingConfig & ([Input] extends [void] ? unknown : { revenueCatUserId: string | null });
  const result: Promise<Result> = trpcClient.storeBilling.config.query({ revenueCat: true } as Input & { revenueCat: true });
  return result;
}

/** Samme nøgleformat som tRPC's egne queries (`[[router, procedure], { type }]`). */
export const STORE_BILLING_CONFIG_KEY = [['storeBilling', 'config'], { type: 'query' }] as const;

/** Butikskøb er slået til, og kontoen har ikke et abonnement fra websitet. */
export function useStoreBillingConfig(active = true) {
  return useQuery({
    queryKey: STORE_BILLING_CONFIG_KEY,
    queryFn: fetchBillingConfig,
    enabled: active,
    retry: 1,
  });
}

/** Efter et køb eller en gendannelse: plan, abonnement og rettigheder hentes igen. */
export function invalidateAfterPurchase(): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: [['storeBilling']] }),
    queryClient.invalidateQueries({ queryKey: [['subscription']] }),
    queryClient.invalidateQueries({ queryKey: [['mobile']] }),
  ]);
}
