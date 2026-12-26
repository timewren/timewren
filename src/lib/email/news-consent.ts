/**
 * Hvem af brugerne har selv sagt ja til nyheder og udsendelser?
 *
 * Ingen endnu. `email_preferences.product_updates` er til fra start og har
 * aldrig haft en kontakt i indstillingerne, så et "til" kan ikke skelnes fra
 * standarden, og ingen kolonne gemmer, hvornår nogen sagde ja. Et rigtigt ja
 * kræver en migration (tidspunkt og den tekst, der blev vist) og en kontakt i
 * indstillingerne. Læs dem her, når de findes; `product_updates = false` skal
 * fortsat gælde som et nej.
 */
export async function usersWithNewsConsent(
  _userIds: readonly string[],
): Promise<ReadonlySet<string>> {
  return new Set();
}
