import { useRouter } from 'expo-router';
import * as React from 'react';
import { holdLostSession, useAuthStore } from './use-auth-store';

/**
 * Fører til login, når sessionen forsvinder. Kun fanerne sender selv videre, så
 * uden dette blev en bruger på fx Ny registrering stående på en skærm, der ikke
 * kunne hente noget. `/` vælger selv mellem login og "uden konto".
 */
export function useLoginAfterLostSession() {
  const router = useRouter();
  const status = useAuthStore.use.status();
  const previous = React.useRef(status);
  React.useEffect(() => {
    const lost = previous.current === 'signIn' && status === 'signOut';
    previous.current = status;
    if (!lost)
      return;
    if (router.canDismiss())
      router.dismissAll();
    router.replace('/');
  }, [router, status]);
}

/** Lad login vente, mens denne tidsformular er åben (se `holdLostSession`). */
export function useHoldLostSession() {
  React.useEffect(() => holdLostSession(), []);
}
