import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GuideCard } from "@/components/timewren-site/GuideParts";
import { SiteShell, siteLocale } from "@/components/timewren-site/SiteShell";
import {
  GUIDES_NAV_LOCALES,
  guidesFeedPath,
} from "@/lib/brands/timewren-guides";
import { siteBaseUrl } from "@/lib/brands/timewren-site-meta";
import { listGuides } from "@/lib/timewren-guides/content";
import {
  guidesIndexJsonLd,
  guidesIndexMetadata,
  jsonLdString,
} from "@/lib/timewren-guides/seo";
import { GUIDES_UI } from "@/lib/timewren-guides/ui";

export const revalidate = 300;

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  return guidesIndexMetadata(await siteLocale(props));
}

export default async function GuidesIndex(props: Props) {
  const locale = await siteLocale(props);
  const guides = listGuides(locale);
  if (!guides.length) notFound();
  const ui = GUIDES_UI[locale];
  return (
    <SiteShell locale={locale} page="/" guidesLocales={GUIDES_NAV_LOCALES}>
      {guidesIndexJsonLd(locale, guides, siteBaseUrl()).map((data) => (
        <script
          key={String(data["@type"])}
          type="application/ld+json"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD, "<" er escapet i jsonLdString
          dangerouslySetInnerHTML={{ __html: jsonLdString(data) }}
        />
      ))}
      <div className="wrap page-head">
        <h1>{ui.guides}</h1>
        <p className="lead">{ui.indexLead}</p>
        <p>
          <a href={guidesFeedPath(locale)}>{ui.rss}</a>
        </p>
      </div>
      <div className="wrap section">
        <ul className="guide-list">
          {guides.map((g) => (
            <GuideCard key={g.slug} guide={g} />
          ))}
        </ul>
      </div>
    </SiteShell>
  );
}
