/**
 * The brand this build was made for. vite.config.ts defines __EXT_BRAND__
 * from EXT_BRAND; the constant comparison lets the bundler drop the other
 * brand's data, so a TimeWren build carries no TimeTrack origins and vice
 * versa (scripts/verify-brand.mjs checks it). Without the define (unit tests)
 * the brand is TimeTrack.
 */
import {
  type Brand,
  TIMETRACK,
  TIMETRACK_DOMAIN,
  TIMEWREN,
  TIMEWREN_DOMAIN,
} from "./brands";

export type { Brand, BrandId } from "./brands";

declare const __EXT_BRAND__: string | undefined;

export const IS_TIMEWREN =
  typeof __EXT_BRAND__ !== "undefined" && __EXT_BRAND__ === "timewren";

export const BRAND: Brand = IS_TIMEWREN ? TIMEWREN : TIMETRACK;

/**
 * The other brand's Cloud domain, refused as a self-hosted server too (an
 * account belongs to one brand). Only the bare domain is carried over, not
 * the other brand's origins or name.
 */
export const OTHER_BRAND_DOMAINS: readonly string[] = IS_TIMEWREN
  ? [TIMETRACK_DOMAIN]
  : [TIMEWREN_DOMAIN];
