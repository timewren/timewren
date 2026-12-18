import type { BrandKey } from "@/lib/brands/registry";

export const websiteIds = {
  timetrack: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID?.trim(),
  timewren: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID_TIMEWREN?.trim(),
};

// The same static build also runs on app and custom domains. Never fall back
// to the build brand for an unrecognised host.
export function marketingSite(
  host: string,
  ids: Partial<Record<BrandKey, string>> = websiteIds,
) {
  switch (host) {
    case "timetrack.dk":
    case "www.timetrack.dk":
      return ids.timetrack;
    case "timewren.com":
    case "www.timewren.com":
      return ids.timewren;
    default:
      return undefined;
  }
}
