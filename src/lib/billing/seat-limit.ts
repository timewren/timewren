/** Abonnementssiden i appen. */
export const SUBSCRIPTION_PATH = "/dashboard/settings/subscription";

/**
 * Fejlkoden, når en invitation afvises, fordi organisationen er fuld. Serveren
 * (auth.ts) sender den, og organisationssiden viser et link til planerne ud fra
 * den (#1307).
 */
export const SEAT_LIMIT_CODE = "SEAT_LIMIT_REACHED";
