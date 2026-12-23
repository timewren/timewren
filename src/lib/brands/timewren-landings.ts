export const BILINGUAL_KEYS = {
  "/european-alternative": "europe",
  "/alternatives/hubstaff": "hubstaff",
  "/alternatives/timely": "timely",
  "/alternatives/freshbooks": "freshbooks",
  "/alternatives/timecamp": "timecamp",
  "/alternatives/jibble": "jibble",
  "/alternatives/paymo": "paymo",
  "/alternatives/everhour": "everhour",
  "/alternatives/tmetric": "tmetric",
  "/alternatives/rescuetime": "rescuetime",
  "/compare/toggl-vs-clockify": "togglVsClockify",
  "/compare/harvest-vs-toggl": "harvestVsToggl",
  "/compare/clockify-vs-harvest": "clockifyVsHarvest",
  "/best-time-tracking-europe": "bestEurope",
  "/for/lawyers": "lawyers",
  "/for/developers": "developers",
  "/for/designers": "designers",
} as const;

export const LANDING_KEYS = {
  ...BILINGUAL_KEYS,
  "/for/freelancers": "freelancers",
  "/for/consultants": "consultants",
  "/for/agencies": "agencies",
  "/features/prepaid-hours": "prepaidHours",
  "/features/invoicing": "invoicing",
  "/features/self-hosted": "selfHosted",
  "/features/ai": "ai",
  "/alternatives": "alternatives",
  "/alternatives/toggl": "toggl",
  "/alternatives/clockify": "clockify",
  "/alternatives/harvest": "harvest",
  "/alternatives/kimai": "kimai",
  "/alternatives/solidtime": "solidtime",
} as const;
export type LandingPage = keyof typeof LANDING_KEYS;
export const LANDING_PAGES = Object.keys(LANDING_KEYS) as LandingPage[];

export function landingSourceId(page: LandingPage) {
  return page.slice(1).replaceAll("/", "-");
}

const landingSources = LANDING_PAGES.map(landingSourceId);

export function timewrenLandingSource({
  hostname,
  search,
}: Pick<Location, "hostname" | "search">) {
  if (!/^(?:www\.|app\.)?timewren\.com$/.test(hostname)) return undefined;
  const source = new URLSearchParams(search).get("kilde");
  return landingSources.find((slug) => slug === source);
}
