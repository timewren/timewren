/** Kort tal for adressen, så et nyt billede ikke vises fra browserens cache. */
function versionOf(image: string): string {
  let hash = 5381;
  for (let i = 0; i < image.length; i++) {
    hash = ((hash * 33) ^ image.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Et uploadet profilbillede, når lageret er lokalt og appens adresse ikke er
 * sat (getPublicUrl). Ellers gemmer `/api/upload` en fuld adresse.
 */
const OWN_PICTURE = /^\/api\/files\/public\/profile\/[\w-]+\/[\w-]+\.\w+$/;

/**
 * Adressen, browseren henter et profilbillede fra: altid vores egen server.
 * Et billede med en fuld adresse (login-udbyder eller fillager) hentes gennem
 * /api/users/<id>/avatar, som selv slår adressen op. null = vis initialer.
 */
export function avatarSrc(
  userId: string | null | undefined,
  image: string | null | undefined,
): string | null {
  if (!image) return null;
  if (image.startsWith("data:image/") || OWN_PICTURE.test(image)) return image;
  if (!userId || !/^https?:\/\//i.test(image)) return null;
  return `/api/users/${encodeURIComponent(userId)}/avatar?v=${versionOf(image)}`;
}
