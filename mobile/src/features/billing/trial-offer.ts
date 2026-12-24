import { isTimeWren } from '~/features/server/server-config';
import { trpc } from '~/lib/api';
import { useStoreBillingConfig } from './store-billing-api';

type BillingSignals = { billingEnabled: boolean | undefined; storeBillingEnabled: boolean | undefined };

/**
 * Må vi love "30 dages gratis prøveperiode"? Kun når serveren bekræfter, at den tager betaling
 * (`subscription.billingEnabled` → enabled:true), og i TimeWren desuden at butikskøb er slået til
 * (`storeBilling.config` → enabled:true). Det er de samme signaler som "Abonnement" i Mere-fanen
 * (`showSubscription`). Selvhost uden betaling og TimeWren uden køb har ingen prøveperiode, så
 * de får den neutrale tekst. Mens svarene mangler, vises også den neutrale tekst: hellere intet
 * løfte end et forkert.
 */
export function showTrialOffer(timeWren: boolean, billing: BillingSignals): boolean {
  if (billing.billingEnabled !== true)
    return false;
  return timeWren ? billing.storeBillingEnabled === true : true;
}

/**
 * Hook til skærmene. `storeBilling.config` kræver login, så før login (opret konto) kendes
 * TimeWrens butikskøb ikke, og der loves ingen prøveperiode dér.
 */
export function useTrialOffer({ signedIn }: { signedIn: boolean }): boolean {
  const billingEnabled = trpc.subscription.billingEnabled.useQuery().data?.enabled;
  const storeBillingEnabled = useStoreBillingConfig(signedIn && isTimeWren).data?.enabled;
  return showTrialOffer(isTimeWren, { billingEnabled, storeBillingEnabled });
}
