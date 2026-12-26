import { isTRPCClientError } from '@trpc/client';
import { isStoreDisconnected } from '~/lib/store-disconnected';

/** Kendetegn på en forbigående netværksfejl — appen kan intet, og det er ikke en fejl i appen. */
const NETWORK_HINTS = ['network request failed', 'failed to fetch', 'networkerror'];

/** Koder der er almindelige brugerfejl (udløbet login, manglet adgang, dårligt input). */
const USER_ERROR_CODES = new Set(['UNAUTHORIZED', 'FORBIDDEN', 'BAD_REQUEST', 'NOT_FOUND']);

/** Sand hvis beskeden er den, fetch giver ved tabt forbindelse. */
export function hasNetworkHint(message: string): boolean {
  const lower = message.toLowerCase();
  return NETWORK_HINTS.some(hint => lower.includes(hint));
}

/**
 * Sand hvis et tRPC-kald aldrig fik et brugbart svar: forbindelsen blev tabt, eller
 * noget undervejs (loginside på et netværk, proxy under en deploy) svarede uden JSON.
 * Det gælder også en HTML-fejlside fra vores egen server; den ses i serverens logs.
 * Serveren kan godt have udført kaldet.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (!isTRPCClientError(error))
    return false;
  if (error.data == null && error.cause instanceof SyntaxError)
    return true;

  // Ved netfejl er beskeden fra fetch'en ("Network request failed"), og den
  // kan også ligge på `cause` hvis den er blevet pakket ind.
  return [error.message, error.cause?.message ?? ''].some(hasNetworkHint);
}

/**
 * Hvad der skal sendes til crash-rapportering.
 * Kun uventede serverfejl og ukendte fejl rapporteres — tabt net og brugerfejl er støj.
 */
export function shouldReportError(error: unknown): boolean {
  if (isStoreDisconnected(error) || isNetworkFailure(error))
    return false;
  // Kald uden om tRPC (login, udbydere) kaster fetch'ens egen fejl.
  if (error instanceof TypeError && hasNetworkHint(error.message))
    return false;

  if (isTRPCClientError(error) && error.data?.code && USER_ERROR_CODES.has(error.data.code))
    return false;

  return true;
}
