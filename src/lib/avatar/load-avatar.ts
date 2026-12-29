/**
 * Henter et profilbillede for serveren. Adressen står i users.image, som
 * brugeren selv kan sætte, så kun login-udbydernes billedværter og vores eget
 * fillager bruges.
 */
import { getPublicUrl, prefixKey } from "@/lib/s3";
import { OAUTH_AVATAR_IMG_SOURCES } from "@/lib/security-headers";
import { getObjectStream } from "@/lib/storage/objects";
import { createPinnedFetch } from "@/lib/utils/pinned-fetch";
import { readLimited } from "@/lib/utils/read-limited";

const MAX_AVATAR_BYTES = 1024 * 1024;
/** Egne uploads: højst det, `/api/upload` tager imod. */
const MAX_STORED_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
/** Mappen, `/api/upload` lægger profilbilleder i. */
const STORED_AVATAR_KEY = /^profile\/[\w-]+\/[\w-]+\.\w+$/;
const PROVIDER_ORIGINS = new Set<string>(OAUTH_AVATAR_IMG_SOURCES);

const fetchPublic = createPinnedFetch(undefined, MAX_AVATAR_BYTES, "Avatar");

export type AvatarMime =
  "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export interface Avatar {
  data: Buffer;
  mime: AvatarMime;
}

/** Typen ud fra selve filen, ikke hvad afsenderen påstår. svg er ukendt. */
function imageMime(data: Buffer): AvatarMime | null {
  const head = data.toString("latin1", 0, 12);
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  return null;
}

async function readAvatar(
  image: string,
  fetchAvatar: typeof fetch,
): Promise<Buffer | null> {
  // Egne uploads læses fra lageret; dets adresse kan være intern.
  const ownBase = getPublicUrl("");
  const key = image.startsWith(ownBase) ? image.slice(ownBase.length) : "";
  if (STORED_AVATAR_KEY.test(key)) {
    const object = await getObjectStream(prefixKey(key));
    return object ? readLimited(object.stream, MAX_STORED_BYTES) : null;
  }

  const url = new URL(image);
  // origin dækker protokol, vært og port
  if (!PROVIDER_ORIGINS.has(url.origin) || url.username || url.password) {
    return null;
  }
  const response = await fetchAvatar(url, {
    headers: { "User-Agent": "TimeTrack-Avatar" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response.ok && response.body
    ? readLimited(response.body, MAX_AVATAR_BYTES)
    : null;
}

/** Billedet, eller null ved enhver afvisning eller fejl. */
export async function loadAvatar(
  image: string,
  fetchAvatar: typeof fetch = fetchPublic,
): Promise<Avatar | null> {
  try {
    const data = await readAvatar(image, fetchAvatar);
    if (!data) return null;
    const mime = imageMime(data);
    return mime ? { data, mime } : null;
  } catch {
    return null;
  }
}
