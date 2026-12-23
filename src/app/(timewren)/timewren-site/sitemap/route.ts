import { siteBaseUrl, siteSitemapXml } from "@/lib/brands/timewren-site-meta";
import { docsSitemapEntries } from "@/lib/timewren-docs/content";
import { guidesSitemapEntries } from "@/lib/timewren-guides/content";
import { guideSitemapUrls } from "@/lib/timewren-guides/seo";

// Nås kun via middleware-rewrite fra /sitemap.xml på TimeWrens marketinghost.
// Dynamisk, så BRANDS_CONFIG (primærhosten) læses ved kørsel, ikke ved build.
export const dynamic = "force-dynamic";

export function GET() {
  const base = siteBaseUrl();
  return new Response(
    siteSitemapXml(
      base,
      docsSitemapEntries(),
      guideSitemapUrls(base, guidesSitemapEntries()),
    ),
    { headers: { "content-type": "application/xml; charset=utf-8" } },
  );
}
