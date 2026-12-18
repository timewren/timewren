/**
 * The two brands the extension is built as: TimeTrack (timetrack.dk, Danish)
 * and TimeWren (open source, English). One codebase, one build per brand:
 * `EXT_BRAND=timewren npm run build` (vite.config.ts). The default is
 * TimeTrack, so the existing builds and store listing stay as they are.
 *
 * Pure data and pure functions only: vite.config.ts imports this file in Node,
 * so nothing here may touch `chrome` or the DOM.
 */

export type BrandId = "timetrack" | "timewren";
export const BRAND_IDS: readonly BrandId[] = ["timetrack", "timewren"];

export interface Brand {
  id: BrandId;
  /** Product name in UI text, the manifest title and store texts. */
  name: string;
  /** UI language when the browser's language is not supported, and the manifest's default_locale. */
  defaultLocale: "da" | "en";
  /** Default server (web app and API). An account belongs to one brand. */
  webAppUrl: string;
  /** Registrable domain of the brand's Cloud. Other brands' builds refuse every host under it. */
  domain: string;
  /** First-party origins accepted without the optional host permission. */
  origins: readonly string[];
  /** The manifest's host_permissions. */
  hostPermissions: readonly string[];
  /** "Learn more" link in the settings. */
  infoUrl: string;
  /** Firefox add-on id (browser_specific_settings.gecko.id). */
  geckoId: string;
  /** Chrome Web Store item id; null until the brand has a listing. */
  chromeWebStoreId: string | null;
  /** Whether the add-on is listed on addons.mozilla.org (rating link). */
  listedOnAmo: boolean;
  /** Icon folder, relative to browser-extension/. Same file names in every brand. */
  iconsDir: string;
  /** Build folders, relative to browser-extension/. */
  outDir: { chrome: string; firefox: string };
  /** Prefix of the store zips in release/. */
  packagePrefix: string;
  /**
   * Icon tooltip when the server needs a newer extension; null means the
   * translated notifications.updateTitle. TimeTrack keeps its Danish text.
   */
  tooOldTitle: string | null;
}

export const TIMETRACK_DOMAIN = "timetrack.dk";

export const TIMETRACK: Brand = {
  id: "timetrack",
  name: "TimeTrack",
  defaultLocale: "da",
  webAppUrl: "https://timetrack.dk",
  domain: TIMETRACK_DOMAIN,
  origins: [
    "https://timetrack.dk",
    "https://www.timetrack.dk",
    // Subdomain split (app.*) + staging (beta.*) — lets the settings apiUrl
    // field accept these first-party hosts.
    "https://app.timetrack.dk",
    "https://beta.timetrack.dk",
  ],
  hostPermissions: ["https://timetrack.dk/*", "https://*.timetrack.dk/*"],
  infoUrl: "https://timetrack.dk/browser-extension",
  geckoId: "timetrack@timetrack.dk",
  chromeWebStoreId: "omfnfamlmdfaobhcphdfhcnihcllekof",
  listedOnAmo: true,
  iconsDir: "public/icons",
  outDir: { chrome: "dist", firefox: "dist-firefox" },
  packagePrefix: "timetrack-extension",
  tooOldTitle: "Opdatér TimeTrack-udvidelsen",
};

/**
 * TimeWren Cloud's hosts. Placeholders, the same as in the web app's
 * src/lib/brands/registry.ts; the real domains live in BRANDS_CONFIG outside
 * the repository. The app runs on the first host. Change them here before the
 * first TimeWren release (see README, "Brands").
 */
export const TIMEWREN_DOMAIN = "timewren.com";
const TIMEWREN_HOSTS = [
  TIMEWREN_DOMAIN,
  `www.${TIMEWREN_DOMAIN}`,
  `app.${TIMEWREN_DOMAIN}`,
];

export const TIMEWREN: Brand = {
  id: "timewren",
  name: "TimeWren",
  defaultLocale: "en",
  webAppUrl: `https://${TIMEWREN_HOSTS[0]}`,
  domain: TIMEWREN_DOMAIN,
  origins: TIMEWREN_HOSTS.map((host) => `https://${host}`),
  hostPermissions: TIMEWREN_HOSTS.map((host) => `https://${host}/*`),
  infoUrl: `https://${TIMEWREN_HOSTS[0]}/docs/apps/browser-extension`,
  // Placeholder until the add-on is registered on addons.mozilla.org. AMO ties
  // the listing to this id, so it cannot change after the first upload.
  geckoId: "timewren-extension@timewren.com",
  chromeWebStoreId: null,
  listedOnAmo: false,
  iconsDir: "public/icons-timewren",
  outDir: { chrome: "dist-timewren", firefox: "dist-timewren-firefox" },
  packagePrefix: "timewren-extension",
  tooOldTitle: null,
};

export const BRANDS: Record<BrandId, Brand> = {
  timetrack: TIMETRACK,
  timewren: TIMEWREN,
};

/** EXT_BRAND from the environment; empty means TimeTrack, anything unknown fails the build. */
export function brandFromEnv(value: string | undefined): Brand {
  const id = (value ?? "").trim() || "timetrack";
  if (!(BRAND_IDS as readonly string[]).includes(id)) {
    throw new Error(
      `Unknown EXT_BRAND "${id}" (expected ${BRAND_IDS.join(" or ")})`,
    );
  }
  return BRANDS[id as BrandId];
}

/** The catalogs and _locales name the product "TimeTrack"; other brands get their own name. */
export function brandText(text: string, brand: Brand): string {
  return brand.id === "timetrack"
    ? text
    : text.replace(/TimeTrack/g, brand.name);
}

type Json = Record<string, unknown>;

/**
 * The brand's manifest from manifest.json / manifest.firefox.json (the
 * TimeTrack manifests are the source). TimeTrack gets its manifest unchanged.
 */
export function brandManifest(manifest: Json, brand: Brand): Json {
  if (brand.id === "timetrack") return manifest;
  const out: Json = {
    ...manifest,
    short_name: brand.name,
    default_locale: brand.defaultLocale,
    homepage_url: brand.infoUrl,
    host_permissions: [...brand.hostPermissions],
    action: {
      ...(manifest.action as Json),
      default_title: brand.name,
    },
  };
  const settings = manifest.browser_specific_settings as Json | undefined;
  if (settings?.gecko) {
    out.browser_specific_settings = {
      ...settings,
      gecko: { ...(settings.gecko as Json), id: brand.geckoId },
    };
  }
  return out;
}

/** One _locales/<lang>/messages.json with the brand's name. */
export function brandLocaleMessages(messages: Json, brand: Brand): Json {
  if (brand.id === "timetrack") return messages;
  return JSON.parse(brandText(JSON.stringify(messages), brand)) as Json;
}
