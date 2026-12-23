/**
 * The mobile apps in App Store and Google Play, per brand. This is the only
 * place the store IDs live: the download pages, the landing pages and the
 * Smart App Banner all read from here.
 *
 * Android lives on the Mahoje Play account under its own package names (the
 * iOS bundle ids are unchanged). `playLive: false` hides a brand's Play link
 * and shows "coming soon" instead, plus the APK (`apkUrl`) where a brand has
 * one.
 *
 * `extensionUrl` is the brand's browser extension in the Chrome Web Store. A
 * brand without a listing has none, and must never be sent to another brand's
 * (#1302).
 *
 * App Store URLs have no country segment (/us/), so Apple sends visitors to
 * their own store.
 */
export type StoreBrand = "timetrack" | "timewren";

interface StoreApp {
  /** Numeric App Store ID (apps.apple.com/app/id<id>). */
  appStoreId: string;
  /** Android package name (play.google.com/store/apps/details?id=<pkg>). */
  playPackage: string;
  /** True once the Play listing is public. */
  playLive: boolean;
  /**
   * A signed APK on GitHub for installing without Play. Shown only while the
   * Play listing is not public.
   */
  apkUrl?: string;
  /** The Chrome Web Store listing of the browser extension, once there is one. */
  extensionUrl?: string;
}

export const STORE_APPS: Record<StoreBrand, StoreApp> = {
  timetrack: {
    appStoreId: "6812371822",
    playPackage: "dk.mahoje.timetrack",
    playLive: true,
    extensionUrl:
      "https://chromewebstore.google.com/detail/omfnfamlmdfaobhcphdfhcnihcllekof",
  },
  timewren: {
    appStoreId: "6832757501",
    playPackage: "com.mahoje.timewren",
    playLive: true,
    apkUrl:
      "https://github.com/mahope/timetrack-releases/releases/download/timewren-android-v1.0.2/TimeWren_1.0.2_android.apk",
  },
};

/** Build-and-load guide for a brand whose extension is in no store yet. */
export const EXTENSION_GUIDE_URL =
  "https://timewren.com/docs/apps/browser-extension";

/** The extension's store listing, or undefined when the brand has none. */
export function extensionStoreUrl(brand: string): string | undefined {
  return STORE_APPS[brand === "timetrack" ? "timetrack" : "timewren"]
    .extensionUrl;
}

export function appStoreUrl(brand: StoreBrand): string {
  return `https://apps.apple.com/app/id${STORE_APPS[brand].appStoreId}`;
}

/** Only the TimeWren Android app can sign in to a self-hosted server. */
export function androidStoreAppWorksHere(brand: StoreBrand, cloud: boolean) {
  return cloud || brand === "timewren";
}

/** The Play listing, or undefined while the brand's Android app is not public. */
export function playStoreUrl(
  brand: StoreBrand,
  apps: Record<StoreBrand, StoreApp> = STORE_APPS,
): string | undefined {
  const app = apps[brand];
  return app.playLive
    ? `https://play.google.com/store/apps/details?id=${app.playPackage}`
    : undefined;
}

/** The APK download, or undefined once Play is live or when there is none. */
export function androidApkUrl(
  brand: StoreBrand,
  apps: Record<StoreBrand, StoreApp> = STORE_APPS,
): string | undefined {
  const app = apps[brand];
  return app.playLive ? undefined : app.apkUrl;
}

/**
 * Safari's Smart App Banner for Next metadata (`itunes`), which renders
 * `<meta name="apple-itunes-app" content="app-id=…">`.
 */
export function smartAppBanner(brand: StoreBrand) {
  return { appId: STORE_APPS[brand].appStoreId };
}

/** Apple's official "Download on the App Store" badge, stored in public/. */
export function appStoreBadge(
  locale: string,
  tone: "black" | "white" = "black",
): string {
  const l = ["da", "de", "es"].includes(locale) ? locale : "en";
  return `/badges/app-store/${l}-${tone}.svg`;
}
