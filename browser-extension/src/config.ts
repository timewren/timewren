import { t } from "./i18n/core";
/**
 * Extension Configuration
 *
 * The default server and the first-party origins come from the build's brand
 * (src/brand/brands.ts). After changing them, rebuild: npm run build
 */

import { BRAND, OTHER_BRAND_DOMAINS } from "./brand";
import { normalizeServerAddress } from "./server-discovery";

// Defaults (production)
export const DEFAULT_WEB_APP_URL = BRAND.webAppUrl;
export const DEFAULT_API_URL = `${DEFAULT_WEB_APP_URL}/api/trpc`;

export const WEB_APP_URL = DEFAULT_WEB_APP_URL;
let approvedOrigin: string | null = null;

/**
 * Built-in origins; custom origins additionally require a saved permission
 * grant. Only the build's own brand: an account belongs to one brand.
 */
const ALLOWED_ORIGINS = BRAND.origins;

export function isFirstPartyApiUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const origin = parsed.origin;
    return ALLOWED_ORIGINS.some(
      (allowed) => origin === allowed || origin === new URL(allowed).origin,
    );
  } catch {
    return false;
  }
}

/** Any host under another brand's Cloud domain: refused, also as a self-hosted server. */
function isOtherBrandUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/\.$/, "");
    return OTHER_BRAND_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    );
  } catch {
    return false;
  }
}

function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";

  // Allow users to paste full API URL or base URL
  const withoutApi = trimmed.replace(/\/api\/trpc\/?$/i, "");
  const normalized = withoutApi.replace(/\/+$/, "");

  if (isFirstPartyApiUrl(normalized)) {
    const url = new URL(normalized);
    return url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
      ? ""
      : url.origin;
  }
  if (isOtherBrandUrl(normalized)) return "";
  try {
    return normalizeServerAddress(
      normalized,
      import.meta.env.MODE === "development",
    );
  } catch {
    return "";
  }
}

export function apiBrand(apiUrl: string) {
  return /(^|\.)timewren\.com$/.test(new URL(apiUrl).hostname)
    ? "timewren"
    : BRAND.id;
}

export async function resolveApiUrl(): Promise<string> {
  const result = await chrome.storage.local.get([
    "extensionSettings",
    "approvedServerOrigin",
  ]);
  const settings = result.extensionSettings as { apiUrl?: string } | undefined;
  const base = normalizeBaseUrl(settings?.apiUrl || "");
  // A saved address that is no longer accepted (e.g. http://localhost from an
  // older build) falls back to Cloud; tokens are origin-bound, so nothing leaks.
  if (base) {
    if (result.approvedServerOrigin === base) approvedOrigin = base;
    if (
      !isFirstPartyApiUrl(base) &&
      (result.approvedServerOrigin !== base ||
        !(await chrome.permissions.contains({ origins: [`${base}/*`] })))
    )
      throw new Error(t("errors.server.noPermission"));
    return `${base}/api/trpc`;
  }

  return DEFAULT_API_URL;
}

export async function resolveWebAppUrl(): Promise<string> {
  const apiUrl = await resolveApiUrl();
  return apiUrl.replace(/\/api\/trpc$/i, "");
}

/**
 * Derive the web app URL from a settings apiUrl value (synchronous).
 * Use this in components that already have settings loaded.
 */
export function deriveWebAppUrl(apiUrl: string): string {
  const base = (apiUrl || DEFAULT_WEB_APP_URL)
    .replace(/\/api\/trpc\/?$/i, "")
    .replace(/\/+$/, "");
  // Navigation may also use a previously approved custom server. Credential
  // requests separately recheck the browser permission and fail closed.
  return (isFirstPartyApiUrl(base) || base === approvedOrigin) &&
    normalizeBaseUrl(base)
    ? normalizeBaseUrl(base)
    : DEFAULT_WEB_APP_URL;
}

/**
 * Syntaksvalidering. connectServer kontrollerer tilladelse og discovery,
 * før en ny adresse gemmes. Tomt felt = standardadressen.
 */
export function validateApiUrlInput(
  value: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: DEFAULT_WEB_APP_URL };
  const normalized = trimmed
    .replace(/\/api\/trpc\/?$/i, "")
    .replace(/\/+$/, "");
  if (isOtherBrandUrl(normalized)) {
    return { ok: false, error: t("errors.server.notTimeTrack") };
  }
  if (!normalizeBaseUrl(normalized)) {
    return {
      ok: false,
      error: t("errors.url.invalid"),
    };
  }
  return { ok: true, value: normalizeBaseUrl(normalized) };
}
