/** Udløb for en ny API-nøgle, når der ikke er valgt andet: et år frem. */
export function defaultApiKeyExpiry(now = new Date()): Date {
  const expiry = new Date(now);
  expiry.setFullYear(expiry.getFullYear() + 1);
  return expiry;
}
