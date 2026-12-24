/**
 * RevenueCats koder for tabt forbindelse til butikken eller nettet: STORE_PROBLEM (2), NETWORK (10),
 * PRODUCT_REQUEST_TIMED_OUT (32) og OFFLINE_CONNECTION (35). Skrevet ud her, så fejlrapporteringen
 * ikke indlæser det native købsmodul ved opstart.
 */
const DISCONNECTED_CODES = new Set(['2', '10', '32', '35']);

/** Butikken svarer ikke lige nu. Appen kan intet gøre, og det er ikke en fejl i appen. */
export function isStoreDisconnected(error: unknown): boolean {
  if (!hasField(error, 'code') || !DISCONNECTED_CODES.has(String(error.code)))
    return false;
  // Koden alene er for almindelig til at kende en RevenueCat-fejl på. React Native giver kun
  // `code`, `message` og `userInfo` videre fra native, så RevenueCats eget felt ligger i `userInfo`.
  // SDK'ets type lover det øverst på fejlen, så begge steder læses.
  return hasField(error, 'underlyingErrorMessage')
    || (hasField(error, 'userInfo') && hasField(error.userInfo, 'underlyingErrorMessage'));
}

function hasField<K extends string>(value: unknown, field: K): value is Record<K, unknown> {
  return typeof value === 'object' && value !== null && field in value;
}
