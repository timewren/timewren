import { notFound } from "next/navigation";
import {
  isSiteLocale,
  OG_KEYS,
  SITE_LOCALES,
} from "@/lib/brands/timewren-site";
import { isOgKey, timewrenPageOg } from "@/lib/og/timewren-page-og";

/*
 * Delingsbilleder pr. side og sprog (/og/<sprog>/<nøgle>.png). Nås kun via
 * middleware-rewrite (src/lib/brands/timewren-site.ts), bygges statisk.
 */

export const dynamicParams = false;

export function generateStaticParams() {
  return SITE_LOCALES.flatMap((locale) =>
    OG_KEYS.map((key) => ({ locale, key })),
  );
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ locale: string; key: string }> },
) {
  const { locale, key } = await params;
  if (!isSiteLocale(locale) || !isOgKey(key)) notFound();
  return timewrenPageOg(locale, key);
}
