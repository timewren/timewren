/**
 * Branche på organisationen (organizations.industry). Valgfri og kun til
 * standarder: hvilket ord appen bruger om et projekt ("sag" for håndværk),
 * og om sagsfelterne (adresse, materialer, kørsel, billeder, timeseddel)
 * vises fremhævet. Branchen giver og fjerner aldrig adgang; alle felter kan
 * bruges af alle organisationer.
 *
 * Sættes i Indstillinger → Virksomhed, via signup-linket `?branche=` (cookie,
 * se INDUSTRY_COOKIE) og senere fra onboardingen (organization.setIndustry).
 */

export const INDUSTRIES = [
  "freelance_it",
  "kreativ",
  "konsulent",
  "haandvaerk",
  "andet",
] as const;

export type Industry = (typeof INDUSTRIES)[number];

/** Cookie med `?branche=` fra landingssiden, læst efter signup. */
export const INDUSTRY_COOKIE = "tt_branche";
export const INDUSTRY_PARAM = "branche";

export function normalizeIndustry(
  raw: string | null | undefined,
): Industry | null {
  const value = raw?.trim().toLowerCase();
  return value && (INDUSTRIES as readonly string[]).includes(value)
    ? (value as Industry)
    : null;
}

/**
 * Cookieværdien er `<branche>.<tidspunkt i sekunder>`: tidspunktet for
 * klikket på landingssiden. Branchen sættes kun i selve signup-forløbet, på
 * den arbejdsplads, der oprettes til den nye konto (createPersonalWorkspace i
 * src/lib/auth.ts), så et kampagnelink aldrig ændrer en eksisterende
 * organisation. Efter signup slettes cookien (IndustryFromSignup).
 */
export function industryCookieValue(industry: Industry, now = Date.now()) {
  return `${industry}.${Math.floor(now / 1000)}`;
}

export function parseIndustryCookie(
  raw: string | null | undefined,
): { industry: Industry; capturedAt: Date } | null {
  const [name, seconds] = (raw ?? "").split(".");
  const industry = normalizeIndustry(name);
  const at = Number(seconds);
  if (!industry || !Number.isInteger(at) || at <= 0) return null;
  return { industry, capturedAt: new Date(at * 1000) };
}

/** Branchen fra signup-requestens Cookie-header (null uden gyldig cookie). */
export function industryFromCookieHeader(
  cookieHeader: string | null | undefined,
): Industry | null {
  const raw = (cookieHeader ?? "")
    .split(/;\s*/)
    .find((c) => c.startsWith(`${INDUSTRY_COOKIE}=`))
    ?.slice(INDUSTRY_COOKIE.length + 1);
  return parseIndustryCookie(raw)?.industry ?? null;
}

/** Håndværk: ordet "sag" og sagsfelterne vises som standard. */
export function isTradeIndustry(industry: string | null | undefined): boolean {
  return industry === "haandvaerk";
}

/** Nøglen for ordet for et projekt i i18n ("project" eller "job"). */
export function projectTermKey(
  industry: string | null | undefined,
): "project" | "job" {
  return isTradeIndustry(industry) ? "job" : "project";
}
