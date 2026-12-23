import { sharedCookieDomain } from "@/lib/consent";

/**
 * Timerne fra en beregner på timetrack.dk, taget med over til den nye konto.
 *
 * Beregnerne ligger på marketing-hosten og kontoen på app-hosten, så de kan
 * ikke dele localStorage. Antal minutter lægges derfor i en kortlivet cookie,
 * når den besøgende selv klikker på næste skridt. Tallet står aldrig i en
 * adresse og sendes aldrig til statistikken. Hjem bruger det kun på en konto
 * uden tidsposter og kun som forslag i tekstfeltet; intet gemmes, før
 * brugeren bekræfter.
 */
export const DRAFT_COOKIE = "tt_udkast";
const DRAFT_SECONDS = 86_400;
const MAX_MINUTES = 24 * 60;

/** Hele minutter i højst et døgn, ellers null. */
export function draftMinutes(value: number): number | null {
  const minutes = Math.round(value);
  return minutes >= 1 && minutes <= MAX_MINUTES ? minutes : null;
}

/** Cookien kan være rettet af andre: kun et rent heltal accepteres. */
export function parseDraft(cookies: string): number | null {
  const raw = cookies
    .split("; ")
    .find((c) => c.startsWith(`${DRAFT_COOKIE}=`))
    ?.slice(DRAFT_COOKIE.length + 1);
  return raw && /^\d{1,4}$/.test(raw) ? draftMinutes(Number(raw)) : null;
}

function writeDraft(value: string, maxAge: number) {
  const domain = sharedCookieDomain();
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API mangler i Safari/Firefox, og cookien skal sættes synkront før navigation
  document.cookie = `${DRAFT_COOKIE}=${value}; path=/; max-age=${maxAge}; SameSite=Lax${secure}${domain ? `; domain=${domain}` : ""}`;
}

export function rememberDraft(value: number) {
  const minutes = draftMinutes(value);
  if (minutes) writeDraft(String(minutes), DRAFT_SECONDS);
}

export function readDraft(): number | null {
  return typeof document === "undefined" ? null : parseDraft(document.cookie);
}

export function clearDraft() {
  if (readDraft() !== null) writeDraft("", 0);
}

/** "1 t 45 min": samme skrivemåde, som tekstfeltet på Hjem forstår. */
export function draftText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} t` : "", rest ? `${rest} min` : ""]
    .filter(Boolean)
    .join(" ");
}

/**
 * Lønnen fra timelønsberegneren til timeprisberegneren. Begge ligger på
 * timetrack.dk, så sessionStorage rækker: værdien bliver i fanen og læses én
 * gang.
 */
const WAGE_KEY = "tt_loen";

export type WageDraft = { monthly: number; hoursPerWeek: number };

function validWage(value: unknown): WageDraft | null {
  const { monthly, hoursPerWeek } = (value ?? {}) as Partial<WageDraft>;
  return typeof monthly === "number" &&
    typeof hoursPerWeek === "number" &&
    monthly > 0 &&
    monthly < 10_000_000 &&
    hoursPerWeek > 0 &&
    hoursPerWeek <= 80
    ? { monthly: Math.round(monthly), hoursPerWeek }
    : null;
}

export function rememberWage(wage: WageDraft) {
  const valid = validWage(wage);
  if (!valid) return;
  try {
    sessionStorage.setItem(WAGE_KEY, JSON.stringify(valid));
  } catch {
    /* Uden lager starter timeprisberegneren bare med sine egne tal. */
  }
}

export function takeWage(): WageDraft | null {
  try {
    const raw = sessionStorage.getItem(WAGE_KEY);
    sessionStorage.removeItem(WAGE_KEY);
    return validWage(JSON.parse(raw ?? "null"));
  } catch {
    return null;
  }
}
