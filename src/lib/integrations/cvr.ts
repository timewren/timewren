import { syncT } from "@/i18n/sync-text";
import { cached } from "@/lib/cache";
import { CVR_API_TIMEOUT_MS } from "@/lib/config";
import { captureServerMessage } from "@/lib/utils/sentry";

export interface CVRCompany {
  cvrNumber: string;
  name: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  industry?: string;
  industryDescription?: string;
  status: string;
  phoneNumber?: string;
  email?: string;
  startDate?: string;
}

/** Svar fra cvrapi.dk gemmes i Valkey i et døgn (sparer kvoten). */
const CVR_CACHE_TTL_SECONDS = 24 * 60 * 60;

export type CvrLookupErrorKind =
  "invalid" | "not_found" | "rate_limited" | "timeout" | "unavailable";

const CVR_ERROR_KEYS: Record<CvrLookupErrorKind, string> = {
  invalid: "integrations.cvr.invalid",
  not_found: "integrations.cvr.notFound",
  rate_limited: "integrations.cvr.rateLimited",
  timeout: "integrations.cvr.timeout",
  unavailable: "integrations.cvr.unavailable",
};

/**
 * Forventet fejl fra CVR-opslaget med en dansk besked, der kan vises direkte.
 * cvrapi.dk rate-limiter og timer ud (Sentry TIMETRACK-1Y); det er ikke
 * fejl i TimeTrack og skal ikke behandles som serverfejl.
 */
export class CvrLookupError extends Error {
  readonly kind: CvrLookupErrorKind;
  constructor(kind: CvrLookupErrorKind) {
    super(syncT(CVR_ERROR_KEYS[kind]));
    this.name = "CvrLookupError";
    this.kind = kind;
  }
}

/** Matcher også på navn: med Turbopack kan klassen findes i flere chunks. */
export function isCvrLookupError(error: unknown): error is CvrLookupError {
  return (
    error instanceof CvrLookupError ||
    (error instanceof Error && error.name === "CvrLookupError")
  );
}

/** Shape of a company from Mahope's CVR service (cvr.mahoje.dk). */
interface MahopeVirksomhed {
  cvr: string;
  navn: string;
  adresse?: {
    vej?: string | null;
    husnummer?: string | null;
    etage?: string | null;
    sidedoer?: string | null;
    postnr?: string | null;
    by?: string | null;
  };
  branche?: { kode: string; tekst?: string | null } | null;
  status?: string | null;
  aktiv?: boolean;
  stiftet?: string | null;
  kontakt?: { email?: string | null; telefon?: string | null };
}

/** A lookup takes about 1 ms, so a slow answer means that something is wrong. */
const MAHOPE_CVR_TIMEOUT_MS = 3000;

function fromMahope(v: MahopeVirksomhed): CVRCompany {
  const a = v.adresse ?? {};
  const etage = [a.etage, a.sidedoer].filter(Boolean).join(" ");
  const street = [a.vej, a.husnummer].filter(Boolean).join(" ");
  return {
    cvrNumber: v.cvr,
    name: v.navn || "",
    address: etage ? `${street}, ${etage}` : street,
    city: a.by || "",
    postalCode: a.postnr || "",
    country: "Danmark",
    industry: v.branche?.kode || undefined,
    industryDescription: v.branche?.tekst || undefined,
    status: v.aktiv === false ? "Ophørt" : "Aktiv",
    phoneNumber: v.kontakt?.telefon || undefined,
    email: v.kontakt?.email || undefined,
    startDate: v.stiftet || undefined,
  };
}

const REPORT_EVERY_MS = 60 * 60 * 1000;
const reportedAt = new Map<string, number>();
/** Failed calls in a row per route of the service, e.g. "/v1/telefon". */
const failedInRow = new Map<string, number>();

/**
 * No other service answers instead, so a rejected key or an outage must be
 * seen. At most every hour per process, and never what the user typed. An
 * error and not a warning: Fejlspor's alert rules start at "error" by default.
 */
function reportServiceFailure(message: string, reason: string): void {
  if (Date.now() - (reportedAt.get(message) ?? 0) < REPORT_EVERY_MS) return;
  reportedAt.set(message, Date.now());
  captureServerMessage(message, {
    level: "error",
    extra: { reason },
    fingerprint: ["cvr-service", message],
  });
}

/** One failed lookup can be a hiccup; the second in a row is reported. */
function outage(route: string, reason: string): void {
  console.error(`[cvr] CVR service failed: ${reason}`);
  const failed = (failedInRow.get(route) ?? 0) + 1;
  failedInRow.set(route, failed);
  if (failed >= 2) reportServiceFailure("CVR service failed", reason);
}

/**
 * Ask Mahope's own CVR service (a local copy of the whole register, ~1 ms per
 * lookup). `undefined` only when no key is set (self-hosted): then the caller
 * uses cvrapi.dk. With a key nothing is ever sent to cvrapi.dk; a failure
 * throws a CvrLookupError that asks the user to try again or fill in the
 * fields. `null` means "not found".
 */
async function mahopeCvr<T>(path: string): Promise<T | null | undefined> {
  const key = process.env.CVR_SERVICE_API_KEY;
  if (!key) return undefined;
  const base = process.env.CVR_SERVICE_URL || "https://cvr.mahoje.dk";
  const route = /^\/v1\/[a-z]+/.exec(path)?.[0] ?? "";
  let failure: CvrLookupErrorKind = "unavailable";
  try {
    const response = await fetch(`${base}${path}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(MAHOPE_CVR_TIMEOUT_MS),
    });
    if (response.ok) {
      const found = (await response.json()) as T;
      failedInRow.delete(route);
      return found;
    }
    // 400: not a valid CVR number or not a Danish phone number
    if (response.status === 404 || response.status === 400) {
      failedInRow.delete(route);
      return null;
    }
    const reason = String(response.status);
    if (response.status === 401 || response.status === 403) {
      console.error(`[cvr] CVR service rejected the key: ${reason}`);
      reportServiceFailure("CVR service rejected CVR_SERVICE_API_KEY", reason);
    } else {
      if (response.status === 429) failure = "rate_limited";
      outage(route, reason);
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown error";
    if (name === "TimeoutError") failure = "timeout";
    // The name only: the text can hold the address with what the user typed
    outage(route, name);
  }
  throw new CvrLookupError(failure);
}

/** The 8 digits of a Danish phone number, with or without +45 in front. */
function danishPhone(digits: string): string | null {
  const local = digits.replace(/^(?:00)?45(?=\d{8}$)/, "");
  return local.length === 8 ? local : null;
}

/**
 * Search in Mahope's own CVR service; `undefined` when no key is set. 8 digits
 * can be a CVR number or a phone number, so both are tried.
 */
async function searchMahope(
  query: string,
  nameParams: string,
): Promise<CVRCompany[] | undefined> {
  if (!process.env.CVR_SERVICE_API_KEY) return undefined;
  const digits = query.replace(/\D/g, "");
  if (digits.length < 8 || !/^\+?\d[\d\s\-+]*$/.test(query)) {
    const found = await mahopeCvr<{
      resultater: { virksomhed: MahopeVirksomhed }[];
    }>(`/v1/soeg?q=${encodeURIComponent(query)}&${nameParams}`);
    return (found?.resultater ?? []).map((r) => fromMahope(r.virksomhed));
  }
  if (digits.length === 8 && !query.startsWith("+")) {
    const company = await mahopeCvr<MahopeVirksomhed>(
      `/v1/virksomhed/${digits}`,
    );
    if (company) return [fromMahope(company)];
  }
  const phone = danishPhone(digits);
  if (!phone) return [];
  const found = await mahopeCvr<{ virksomheder: MahopeVirksomhed[] }>(
    `/v1/telefon/${phone}`,
  );
  return (found?.virksomheder ?? []).map(fromMahope);
}

// biome-ignore lint/suspicious/noExplicitAny: cvrapi.dk's svar er utypet JSON
type CvrApiData = Record<string, any>;

/**
 * Ét kald til cvrapi.dk. Returnerer null, når virksomheden ikke findes, og
 * kaster CvrLookupError ved rate-limit, timeout og andre fejl.
 */
async function fetchCvrApi(param: string): Promise<CvrApiData | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CVR_API_TIMEOUT_MS);

  try {
    const response = await fetch(`https://cvrapi.dk/api?${param}&country=dk`, {
      method: "GET",
      headers: { "User-Agent": "TimeTrack/1.0" },
      signal: controller.signal,
    });

    // cvrapi.dk sender fejl som {"error": "..."}, både med og uden fejlstatus.
    const data: CvrApiData | null = await response.json().catch(() => null);
    const apiError = typeof data?.error === "string" ? data.error : null;

    if (
      response.status === 402 ||
      response.status === 429 ||
      apiError === "QUOTA_EXCEEDED"
    ) {
      throw new CvrLookupError("rate_limited");
    }
    if (response.status === 404 || apiError === "NOT_FOUND") return null;
    if (!response.ok || apiError || !data) {
      console.warn(
        `[cvr] cvrapi.dk svarede ${response.status}${apiError ? ` (${apiError})` : ""}`,
      );
      throw new CvrLookupError("unavailable");
    }
    return data;
  } catch (error) {
    if (isCvrLookupError(error)) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new CvrLookupError("timeout");
    }
    console.warn("[cvr] cvrapi.dk kunne ikke nås:", error);
    throw new CvrLookupError("unavailable");
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Slå en virksomhed op på CVR-nummer: kun hos Mahopes CVR-tjeneste, når
 * CVR_SERVICE_API_KEY er sat, ellers hos cvrapi.dk (gratis og uden nøgle).
 * Kaster CvrLookupError ("not_found", hvis nummeret ikke findes).
 */
export async function lookupCVR(cvrNumber: string): Promise<CVRCompany | null> {
  // Clean CVR number (remove spaces and non-digits)
  const cleanCVR = cvrNumber.replace(/\D/g, "");
  if (cleanCVR.length !== 8) {
    throw new CvrLookupError("invalid");
  }

  const own = await mahopeCvr<MahopeVirksomhed>(`/v1/virksomhed/${cleanCVR}`);
  if (own === null) throw new CvrLookupError("not_found");
  if (own) return fromMahope(own);

  return cached(`cvr:lookup:${cleanCVR}`, CVR_CACHE_TTL_SECONDS, async () => {
    const data = await fetchCvrApi(`vat=${cleanCVR}`);
    if (!data) throw new CvrLookupError("not_found");

    return {
      cvrNumber: cleanCVR,
      name: data.name || "",
      address: data.address || "",
      city: data.city || "",
      postalCode: data.zipcode || "",
      country: "Danmark",
      industry: data.industrycode || undefined,
      industryDescription: data.industrydesc || undefined,
      status: data.enddate ? "Ophørt" : "Aktiv",
      phoneNumber: data.phone || undefined,
      email: data.email || undefined,
      startDate: data.startdate || undefined,
    };
  });
}

/**
 * Smart CVR search. With a key Mahope's service answers (searchMahope).
 * Without one cvrapi.dk is asked, and the query type is auto-detected:
 * - 8 digits → exact CVR lookup (?vat=)
 * - 8 digits with spaces/dashes → cleaned CVR lookup
 * - Mostly digits (8+) → phone search (?phone=)
 * - Otherwise → free-text name search (?search=)
 *
 * Returnerer null uden fund; kaster CvrLookupError, når opslaget fejler.
 */
export async function searchCVR(query: string): Promise<CVRCompany | null> {
  const cleaned = query.trim();
  if (!cleaned) return null;

  const own = await searchMahope(cleaned, "limit=1");
  if (own) return own[0] ?? null;

  const digitsOnly = cleaned.replace(/\D/g, "");

  let param: string;
  if (digitsOnly.length === 8 && /^\d[\d\s-]*$/.test(cleaned)) {
    // Looks like CVR number
    param = `vat=${digitsOnly}`;
  } else if (digitsOnly.length >= 8 && /^\d[\d\s\-+]*$/.test(cleaned)) {
    // Looks like phone number
    param = `phone=${digitsOnly}`;
  } else {
    // Free text — company name search
    param = `search=${encodeURIComponent(cleaned)}`;
  }

  return cached(
    `cvr:search:${cleaned.toLowerCase()}`,
    CVR_CACHE_TTL_SECONDS,
    async () => {
      const data = await fetchCvrApi(param);
      if (!data) return null;

      return {
        cvrNumber: String(data.vat || ""),
        name: data.name || "",
        address: data.address || "",
        city: data.city || "",
        postalCode: data.zipcode || "",
        country: "Danmark",
        industry: data.industrycode ? String(data.industrycode) : undefined,
        industryDescription: data.industrydesc || undefined,
        status: data.enddate ? "Ophørt" : "Aktiv",
        phoneNumber: data.phone || undefined,
        email: data.email || undefined,
        startDate: data.startdate || undefined,
      };
    },
  );
}

/**
 * Name suggestions for a type-ahead (desktop customer form): up to `limit`
 * companies from Mahope's CVR service (fuzzy name search). Without a key it is
 * the single hit from cvrapi.dk. A phone number can belong to several
 * companies, a CVR number to one.
 */
export async function searchCVRMany(
  query: string,
  limit = 8,
): Promise<CVRCompany[]> {
  const cleaned = query.trim();
  if (!cleaned) return [];
  const own = await searchMahope(cleaned, `limit=${limit}&aktiv=true`);
  if (own) return own.slice(0, limit);
  const single = await searchCVR(cleaned);
  return single ? [single] : [];
}

/**
 * Validate CVR number format
 */
export function validateCVRNumber(cvrNumber: string): boolean {
  const cleanCVR = cvrNumber.replace(/\D/g, "");
  return cleanCVR.length === 8;
}

/**
 * Format CVR number with spaces (12 34 56 78)
 */
export function formatCVRNumber(cvrNumber: string): string {
  const cleanCVR = cvrNumber.replace(/\D/g, "");
  if (cleanCVR.length !== 8) return cvrNumber;
  return cleanCVR.replace(/(\d{2})(\d{2})(\d{2})(\d{2})/, "$1 $2 $3 $4");
}
