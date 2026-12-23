export const PORTAL_LINK_DEFAULT_DAYS = 180;

export function portalLinkExpiresAt(
  days: number | null,
  now = new Date(),
): Date | null {
  return days === null
    ? null
    : new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}
