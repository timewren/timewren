import { storage } from '~/lib/storage';

/**
 * Har brugeren selv bedt om et login-link på denne telefon?
 *
 * Et auth-deep-link bærer en færdig sessionscookie, og enhver app eller
 * hjemmeside kan åbne appens scheme. Uden markøren kunne et fremmed link
 * skifte kontoen: brugerens tid ville lande hos afsenderen, og den usendte
 * offline-kø blev tømt som ved et kontoskift (`adoptOwner`).
 */
const EXPECTED_AUTH_LINK_KEY = 'auth.expectedLinkAt';

/** Serverens længstlevende link er mailbekræftelsen (`emailVerification.expiresIn` på web). */
const EXPECTED_AUTH_LINK_MS = 72 * 60 * 60_000;

/** Kaldes, lige før et login startes, der kan ende i et auth-deep-link. */
export function expectAuthLink(): void {
  storage.set(EXPECTED_AUTH_LINK_KEY, String(Date.now()));
}

/** Kaldes, når en konto er logget ind: herefter ventes intet link. */
export function clearExpectedAuthLink(): void {
  storage.remove(EXPECTED_AUTH_LINK_KEY);
}

export function isAuthLinkExpected(): boolean {
  const age = Date.now() - Number(storage.getString(EXPECTED_AUTH_LINK_KEY) ?? Number.NaN);
  return age >= 0 && age <= EXPECTED_AUTH_LINK_MS;
}
