import { getSetCookie } from '@better-auth/expo/client';
import * as Crypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import { hydrateAuth } from '~/features/auth/use-auth-store';
import { isTimeWren } from '~/features/server/server-config';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';
import { SecureStore } from '~/lib/secure-store';
import { storage } from '~/lib/storage';
import { isAuthLinkExpected } from './expected-link';

const COOKIE_KEY = 'timetrack_cookie'; // = `${storagePrefix}_cookie` i authClient

/** Fingeraftryk af det senest behandlede login-link. Selve linket bærer en sessionscookie og gemmes ikke. */
const HANDLED_AUTH_LINK_KEY = 'auth.handledLink';

function linkFingerprint(url: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, url);
}

/**
 * Magic link åbner appen via `timetrack://...?cookie=...` (better-auth's
 * expo-plugin lægger sessionscookien i URL'en, når callbackURL er appens scheme).
 * Sociale logins håndteres af expoClient selv; dette dækker kold start fra e-mail.
 * Kun et login, brugeren selv har startet, må skifte sessionen (`expected-link`).
 * Andre login-links bruges ikke, og det får brugeren at vide.
 */
export async function handleAuthDeepLink(url: string | null): Promise<boolean> {
  if (isTimeWren || !url)
    return false;
  let cookie: string | null = null;
  try {
    cookie = new URL(url).searchParams.get('cookie');
  }
  catch {
    return false;
  }
  if (!cookie)
    return false;
  if (!isAuthLinkExpected()) {
    showMessage({ message: translate('auth.link_ignored'), type: 'warning', duration: 8000 });
    storage.set(HANDLED_AUTH_LINK_KEY, await linkFingerprint(url));
    return false;
  }
  const prev = await SecureStore.getItemAsync(COOKIE_KEY);
  await SecureStore.setItemAsync(COOKIE_KEY, getSetCookie(cookie, prev ?? undefined));
  await hydrateAuth();
  storage.set(HANDLED_AUTH_LINK_KEY, await linkFingerprint(url));
  return true;
}

/**
 * `getInitialURL` giver det samme link igen, når Android genåbner appen fra "Seneste apps", eller
 * når roden monteres på ny. Et link, der allerede er behandlet, springes derfor over uden besked.
 * Fejlede behandlingen, er linket ikke husket og prøves igen.
 */
async function handleStartLink(url: string | null): Promise<void> {
  const handled = storage.getString(HANDLED_AUTH_LINK_KEY);
  if (url && handled && handled === await linkFingerprint(url))
    return;
  await handleAuthDeepLink(url);
}

/** Lyt efter auth-deep-links mens appen kører. Returnerer unsubscribe. */
export function subscribeAuthDeepLinks(): () => void {
  // Et link kan fejle ved opslag eller lagring. Den almindelige loginvej er stadig tilgængelig.
  const ignoreLinkFailure = () => {};
  const sub = Linking.addEventListener('url', ({ url }) => {
    void handleAuthDeepLink(url).catch(ignoreLinkFailure);
  });
  void Linking.getInitialURL().then(handleStartLink).catch(ignoreLinkFailure);
  return () => sub.remove();
}
