import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  CalculatorLink,
  GuideCard,
  GuideCta,
  GuideMeta,
  ProductLink,
} from "@/components/timewren-site/GuideParts";
import { SiteShell, siteLocale } from "@/components/timewren-site/SiteShell";
import { guidesPath } from "@/lib/brands/timewren-guides";
import { siteBaseUrl } from "@/lib/brands/timewren-site-meta";
import {
  getGuide,
  guideLocales,
  guideTranslations,
  listGuides,
  relatedGuides,
} from "@/lib/timewren-guides/content";
import {
  articleJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  guideMetadata,
  jsonLdString,
} from "@/lib/timewren-guides/seo";
import { guidesSource } from "@/lib/timewren-guides/source";
import { GUIDES_UI } from "@/lib/timewren-guides/ui";

export const revalidate = 300;
export const dynamicParams = false;

type Props = { params: Promise<{ locale: string; slug: string }> };

export function generateStaticParams() {
  return guideLocales().flatMap((locale) =>
    listGuides(locale).map((g) => ({ locale, slug: g.slug })),
  );
}

async function resolve(props: Props) {
  const locale = await siteLocale(props);
  const { slug } = await props.params;
  const guide = getGuide(locale, slug);
  const page = guidesSource.getPage([slug], locale);
  if (!guide || !page) notFound();
  return { locale, guide, page };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { guide } = await resolve(props);
  return guideMetadata(guide, guideTranslations(guide.slug));
}

function JsonLd({ data }: { data: object | null }) {
  if (!data) return null;
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD, "<" er escapet i jsonLdString
      dangerouslySetInnerHTML={{
        __html: jsonLdString(data as Record<string, unknown>),
      }}
    />
  );
}

export default async function TimewrenGuide(props: Props) {
  const { locale, guide, page } = await resolve(props);
  const ui = GUIDES_UI[locale];
  const base = siteBaseUrl();
  const MDX = page.data.body;
  const toc = page.data.toc.filter((i) => i.depth === 2);
  const related = relatedGuides(guide);
  return (
    <SiteShell
      locale={locale}
      page="/"
      guidesLocales={guideTranslations(guide.slug)}
      guideSlug={guide.slug}
    >
      <JsonLd data={articleJsonLd(guide, base)} />
      <JsonLd data={breadcrumbJsonLd(guide, base)} />
      <JsonLd data={faqJsonLd(guide)} />
      <article className="wrap guide" data-guide-slug={guide.slug}>
        <nav className="guide-crumbs" aria-label={ui.breadcrumb}>
          <a href={guidesPath(locale)}>{ui.guides}</a>
        </nav>
        <header className="guide-head">
          <h1>{guide.title}</h1>
          <p className="lead">{guide.description}</p>
          <GuideMeta guide={guide} />
        </header>
        {toc.length > 2 ? (
          <nav className="guide-toc" aria-labelledby="guide-toc-title">
            <h2 id="guide-toc-title">{ui.contents}</h2>
            <ol>
              {toc.map((item) => (
                <li key={item.url}>
                  <a href={item.url}>{item.title}</a>
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <div className="guide-body">
          <MDX components={{ ProductLink, CalculatorLink }} />
        </div>
        <GuideCta guide={guide} />
        {related.length ? (
          <section className="guide-related" aria-labelledby="guide-related">
            <h2 id="guide-related">{ui.related}</h2>
            <ul className="guide-list">
              {related.map((g) => (
                <GuideCard key={g.slug} guide={g} />
              ))}
            </ul>
          </section>
        ) : null}
      </article>
    </SiteShell>
  );
}
