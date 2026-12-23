import { isSiteLocale } from "@/lib/brands/timewren-site";
import { listGuides } from "@/lib/timewren-guides/content";
import { guidesFeedXml } from "@/lib/timewren-guides/seo";

// Nås kun via middleware-rewrite fra /guides/feed.xml (og /<sprog>/guides/
// feed.xml) på TimeWrens marketinghost. Dynamisk, så hosten læses ved kørsel.
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ locale: string }> },
) {
  const { locale } = await params;
  const guides = isSiteLocale(locale) ? listGuides(locale) : [];
  if (!isSiteLocale(locale) || !guides.length) {
    return new Response("Not found\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(guidesFeedXml(locale, guides), {
    headers: { "content-type": "application/rss+xml; charset=utf-8" },
  });
}
