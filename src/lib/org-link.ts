/**
 * Links fra mails, der gælder én bestemt organisation (fx et TimeWren-
 * prøvevarsel). `?org=` skifter modtagerens aktive organisation, før siden
 * viser noget, så knappen aldrig åbner en anden organisations abonnement.
 * Parameteren bliver i adressen, så siden forbliver bundet til linkets
 * organisation, og betalingshandlingerne sender den med (se
 * `organizationChanged`).
 */
export const ORG_LINK_PARAM = "org";

/** Abonnementssiden for netop denne organisation. */
export function subscriptionSettingsUrl(
  appUrl: string,
  organizationId: string,
): string {
  const base = appUrl.replace(/\/+$/, "");
  return `${base}/dashboard/settings/subscription?${ORG_LINK_PARAM}=${encodeURIComponent(organizationId)}`;
}

export type OrgLinkGate =
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "switch"; organizationId: string }
  | { kind: "blocked" };

/**
 * Hvad siden må vise for et `?org=`-link. Linkets organisation forbliver
 * målet: kan der ikke skiftes til den (ikke medlem, medlemslisten fejlede,
 * skiftet blev afvist), spærres siden i stedet for at vise den aktive
 * organisations abonnement.
 */
export function orgLinkGate({
  linkOrgId,
  activeOrgId,
  memberOrgIds,
  pending,
  switchFailed,
  matchedBefore = false,
}: {
  linkOrgId: string | null | undefined;
  activeOrgId: string | null | undefined;
  memberOrgIds: readonly string[];
  /** Session eller medlemsliste hentes stadig. */
  pending: boolean;
  switchFailed: boolean;
  /**
   * Linkets organisation har været aktiv på denne side. Skifter sessionen
   * bagefter (fx i en anden fane), spærres siden i stedet for at skifte
   * tilbage og tage brugerens valg i den anden fane.
   */
  matchedBefore?: boolean;
}): OrgLinkGate {
  if (!linkOrgId) return { kind: "none" };
  if (pending) return { kind: "pending" };
  if (linkOrgId === activeOrgId) return { kind: "none" };
  if (matchedBefore || switchFailed || !memberOrgIds.includes(linkOrgId)) {
    return { kind: "blocked" };
  }
  return { kind: "switch", organizationId: linkOrgId };
}

/**
 * Er sessionens aktive organisation en anden end den, siden viste (fx skiftet
 * i en anden fane)? Så må en betalingshandling ikke ramme den aktive.
 * `expected` udeladt = kalderen binder ikke handlingen til en organisation.
 */
export function organizationChanged(
  expected: string | null | undefined,
  activeOrgId: string | null | undefined,
): boolean {
  if (expected === undefined) return false;
  return (expected ?? null) !== (activeOrgId ?? null);
}
