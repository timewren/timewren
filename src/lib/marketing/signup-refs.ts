import {
  type OnboardingPlanTier,
  resolveSignupPlanTier,
} from "@/lib/billing/signup-plan";

/**
 * De `?ref=`-værdier, marketing-siderne selv sætter på signup-linket.
 * Query-værdier er ikke betroede: kun disse må følge med til statistikken.
 * En test finder nye refs på siderne, så listen ikke bliver forældet.
 */
const SIGNUP_REFS = [
  "clockify-alt",
  "effihub-alt",
  "harvest-alt",
  "hourtick-alt",
  "intempus-alt",
  "kundeskab-alt",
  "tidsmester-alt",
  "timelog-alt",
  "timely-alt",
  "timeops-alt",
  "timerr-alt",
  "toggl-alt",
  "segment-selvstaendig",
  "segment-teams-og-bureauer",
  "segment-virksomheder",
  "segment-privat",
  "lp-tidsregistrering",
  "lp-freelancer",
  "lp-klippekort",
  "lp-medarbejdere",
  "hidden-cost-calc",
  "hidden-cost-calc-page",
  "hidden-cost-calc-timepris",
  "desktop-pricing",
  "klippekort-skabelon",
  "klippekort-prisberegner",
] as const;

export function signupRef(value: string | null | undefined) {
  return SIGNUP_REFS.find((ref) => ref === value);
}

/** Plan og kilde fra signup-linket; ukendte værdier droppes. */
export function signupOrigin(search: string): {
  plan?: OnboardingPlanTier;
  ref?: string;
} {
  const params = new URLSearchParams(search);
  const ref = signupRef(params.get("ref"));
  const plan = resolveSignupPlanTier({ plan: params.get("plan"), ref });
  return { ...(plan ? { plan } : {}), ...(ref ? { ref } : {}) };
}

/**
 * Fast markør på signup-linket (docs/telemetry.md): statistik var tilladt på
 * marketing-hosten, da der blev klikket. App-hosten kan ikke selv læse et
 * fravalg, der kun ligger i marketing-hostens localStorage.
 */
export const STATISTICS_PARAM = "statistik";

export function hasStatisticsMarker(search: string): boolean {
  return new URLSearchParams(search).get(STATISTICS_PARAM) === "1";
}

/**
 * Den første side i besøget på marketing-hosten, fx "/minutter-til-timer".
 * Følger med signup-linket sammen med markøren, så tilmeldinger kan ses pr.
 * landingsside. Kun en sti med små bogstaver og bindestreger (og et årstal
 * til sidst) går igennem, så hverken id'er, tokens eller søgetekst kan komme
 * med til statistikken.
 */
export const LANDING_PARAM = "landing";
const LANDING_PART = "(?:n8n|[a-z]+)(?:-[a-z]+|-20\\d\\d|-365)*";
const LANDING_PATH = new RegExp(
  `^/(?:${LANDING_PART}(?:/${LANDING_PART}){0,2})?$`,
);

export function landingPath(value: string | null | undefined) {
  return value && value.length <= 80 && LANDING_PATH.test(value)
    ? value
    : undefined;
}

/** Fjerner målingens parametre, så et delt link ikke bærer dem videre. */
export function forgetStatisticsMarker() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(STATISTICS_PARAM)) return;
  url.searchParams.delete(STATISTICS_PARAM);
  url.searchParams.delete(LANDING_PARAM);
  window.history.replaceState(window.history.state, "", url);
}

/** Det, en OAuth-tilmelding skal bære gennem udbyderen for at blive talt. */
export function signupCallbackQuery(search: string): string {
  const { ref } = signupOrigin(search);
  const marker = hasStatisticsMarker(search);
  const landing = marker
    ? landingPath(new URLSearchParams(search).get(LANDING_PARAM))
    : undefined;
  return `${ref ? `&ref=${ref}` : ""}${marker ? `&${STATISTICS_PARAM}=1` : ""}${landing ? `&${LANDING_PARAM}=${encodeURIComponent(landing)}` : ""}`;
}
