/**
 * Logoer til PDF'er. Adressen er brugerens egen, så serveren henter den kun
 * over https fra en offentlig adresse, med loft over størrelse og tid, og kun
 * som et billede. PDF-motorerne får bytes og henter aldrig selv.
 */
import sharp from "sharp";
import { getPublicUrl, prefixKey } from "@/lib/s3";
import { getObjectStream } from "@/lib/storage/objects";
import { SHARP_INPUT_OPTIONS } from "@/lib/upload/limits";
import { createPinnedFetch } from "@/lib/utils/pinned-fetch";

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const LOGO_TIMEOUT_MS = 4_000;
/** Mapperne, `/api/upload` lægger offentlige billeder i. */
const PUBLIC_LOGO_KEY =
  /^(?:profile|logos|uploads|favicons)\/[\w-]+\/[\w-]+\.\w+$/;

const fetchPublic = createPinnedFetch(undefined, MAX_LOGO_BYTES);

export interface PdfLogo {
  data: Buffer;
  mime: "image/png" | "image/jpeg";
}

async function readLimited(
  stream: ReadableStream<Uint8Array>,
): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > MAX_LOGO_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

async function readLogo(
  url: string,
  fetchLogo: typeof fetch,
): Promise<Buffer | null> {
  // Egne uploads læses fra lageret; dets adresse kan være intern.
  const ownBase = getPublicUrl("");
  const key = url.startsWith(ownBase) ? url.slice(ownBase.length) : "";
  if (PUBLIC_LOGO_KEY.test(key)) {
    const object = await getObjectStream(prefixKey(key));
    return object ? readLimited(object.stream) : null;
  }
  if (!url.startsWith("https://")) return null;
  const response = await fetchLogo(url, {
    signal: AbortSignal.timeout(LOGO_TIMEOUT_MS),
  });
  return response.ok && response.body ? readLimited(response.body) : null;
}

/** Logoet som PNG eller JPEG, eller null: så laves PDF'en uden logo. */
export async function loadPdfLogo(
  url: string | null | undefined,
  fetchLogo: typeof fetch = fetchPublic,
): Promise<PdfLogo | null> {
  if (!url) return null;
  try {
    const data = await readLogo(url, fetchLogo);
    if (!data) return null;
    const image = sharp(data, SHARP_INPUT_OPTIONS);
    const { format } = await image.metadata();
    if (format === "png") return { data, mime: "image/png" };
    if (format === "jpeg") return { data, mime: "image/jpeg" };
    if (format !== "webp" && format !== "gif") return null;
    return { data: await image.png().toBuffer(), mime: "image/png" };
  } catch {
    return null;
  }
}

export async function loadPdfLogoDataUri(
  url: string | null | undefined,
): Promise<string | null> {
  const logo = await loadPdfLogo(url);
  return logo && `data:${logo.mime};base64,${logo.data.toString("base64")}`;
}

interface LogoProps {
  template?: { logoUrl?: string | null } | null;
  companyProfile?: { logoUrl?: string | null } | null;
}

/** Fakturaens props med logoet som data-URI, valgt som i dokumentet. */
export async function withInlineLogo<T extends LogoProps>(
  props: T,
): Promise<T> {
  const logoUrl = await loadPdfLogoDataUri(
    props.template?.logoUrl || props.companyProfile?.logoUrl,
  );
  return {
    ...props,
    template: props.template && { ...props.template, logoUrl },
    companyProfile: props.companyProfile && {
      ...props.companyProfile,
      logoUrl,
    },
  };
}
