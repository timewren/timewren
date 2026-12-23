/**
 * Et klippekort er kun aktivt i portalen, når `is_active` er sat til true.
 * Kolonnen er nullable (schema.ts), og `publicPortal.requestRenewal` kræver
 * `is_active = true` i SQL. Et NULL-kort vist som aktivt fik en forny-knap,
 * som serveren altid afviste, og knappen kom igen efter genindlæsningen
 * (TIMETRACK-27). Samme regel her og på serveren.
 */
export function isActivePortalPackage(pkg: {
  isActive: boolean | null;
}): boolean {
  return pkg.isActive === true;
}
