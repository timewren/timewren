import "./landing.css";
import { notFound } from "next/navigation";
import { Comparison } from "@/components/timewren-site/Comparison";
import { JsonLd } from "@/components/timewren-site/JsonLd";
import { Screen } from "@/components/timewren-site/Screen";
import { SiteShell } from "@/components/timewren-site/SiteShell";
import de from "@/i18n/timewren-site/pages/de.json";
import en from "@/i18n/timewren-site/pages/en.json";
import es from "@/i18n/timewren-site/pages/es.json";
import ui from "@/i18n/timewren-site/pages/ui.json";
import { TIMEWREN_TRIAL_DAYS } from "@/lib/billing/timewren-stripe";
import { docsPath } from "@/lib/brands/timewren-docs";
import { FEATURE_DOCS } from "@/lib/brands/timewren-feature-docs";
import { guidesPath, localizedGuideSlug } from "@/lib/brands/timewren-guides";
import { landingSourceId } from "@/lib/brands/timewren-landings";
import {
  isSiteLocale,
  LANDING_KEYS,
  LANDING_PAGES,
  pageLocales,
  sitePath,
} from "@/lib/brands/timewren-site";
import {
  getSiteMessages,
  landingMeta,
  REPO_URL,
} from "@/lib/brands/timewren-site-copy";
import { cloudSignupUrl, siteMetadata } from "@/lib/brands/timewren-site-meta";
import { getDocPage } from "@/lib/timewren-docs/content";

export const revalidate = 300;
export const dynamicParams = false;

type Params = { params: Promise<{ locale: string; path: string[] }> };

// Emit complete tuples. An empty result for the Danish parent leaves a
// partial route in Next's static paths and prevents prerendering this group.
export function generateStaticParams() {
  return LANDING_PAGES.flatMap((page) =>
    pageLocales(page).map((locale) => ({
      locale,
      path: page.slice(1).split("/"),
    })),
  );
}

async function resolve({ params }: Params) {
  const { locale, path } = await params;
  const page = LANDING_PAGES.find((p) => p === `/${path.join("/")}`);
  if (
    !page ||
    !isSiteLocale(locale) ||
    locale === "da" ||
    !pageLocales(page).includes(locale)
  )
    notFound();
  return { locale, page };
}

export async function generateMetadata(props: Params) {
  const { locale, page } = await resolve(props);
  return siteMetadata(page, locale);
}

const articles = { en, de, es: { ...en, ...es } };
const shots = {
  "/for/lawyers": ["invoices", 2],
  "/for/developers": ["timer", 0],
  "/for/designers": ["prepaid-hours", null],
  "/for/freelancers": ["timer", 0],
  "/for/consultants": ["prepaid-hours", null],
  "/for/agencies": ["reports", 5],
  "/features/prepaid-hours": ["prepaid-hours", null],
  "/features/invoicing": ["invoices", 2],
} as const;

export default async function Landing(props: Params) {
  const { locale, page } = await resolve(props);
  const article = articles[locale][page];
  const { heading, intro, sections } = article;
  const copy = ui[locale];
  const m = getSiteMessages(locale);
  const shot = Object.hasOwn(shots, page)
    ? shots[page as keyof typeof shots]
    : null;
  const links = FEATURE_DOCS.filter((item) => item.page === page);
  const hub = page === "/alternatives" || page === "/european-alternative";
  const meta = landingMeta(locale);
  const signup = new URL(cloudSignupUrl());
  signup.searchParams.set("kilde", landingSourceId(page));
  if (locale !== "es") signup.searchParams.set("plan", "solo");
  return (
    <SiteShell locale={locale} page={page}>
      <article className="landing">
        <header className="band">
          <div className="wrap landing-head">
            <div>
              <h1>{heading}</h1>
              <p className="lead">{intro}</p>
              <div className="actions">
                <a
                  className="btn"
                  data-signup-location="hero"
                  data-signup-plan={locale === "es" ? undefined : "solo"}
                  href={signup.href}
                >
                  {locale === "es"
                    ? copy.cloud
                    : ui[locale].trial.replace(
                        "{days}",
                        String(TIMEWREN_TRIAL_DAYS),
                      )}
                </a>
                <a
                  className="btn btn-quiet"
                  href={sitePath("/self-hosting", locale)}
                >
                  {copy.self}
                </a>
              </div>
              <p className="landing-note">
                {copy.trialNote.replace("{days}", String(TIMEWREN_TRIAL_DAYS))}
              </p>
            </div>
            {shot && (
              <Screen
                name={shot[0]}
                locale={locale}
                alt={
                  shot[1] === null
                    ? m.home.prepaid.shotAlt
                    : m.home.features.items[shot[1]].alt
                }
                half
                preload
              />
            )}
          </div>
        </header>
        <div className="wrap landing-body">
          <aside>
            {hub && (
              <>
                <h2>{copy.groups[2]}</h2>
                {LANDING_PAGES.filter(
                  (p) =>
                    pageLocales(p).includes(locale) &&
                    (p.startsWith("/alternatives/") ||
                      p.startsWith("/compare/") ||
                      p === "/best-time-tracking-europe"),
                ).map((p) => (
                  <a key={p} href={sitePath(p, locale)}>
                    {meta[LANDING_KEYS[p]].label}
                  </a>
                ))}
              </>
            )}
            {links.length > 0 && (
              <>
                <h2>{m.nav.docs}</h2>
                {links.map(({ slug }) => {
                  const slugs = slug.split("/");
                  return (
                    <a key={slug} href={docsPath(slugs, locale)}>
                      {getDocPage(locale, slugs)?.title}
                    </a>
                  );
                })}
              </>
            )}
            <h2>TimeWren</h2>
            <a href={sitePath("/pricing", locale)}>{m.nav.pricing}</a>
            {locale !== "es" && (
              <a
                href={guidesPath(
                  locale,
                  localizedGuideSlug(locale, "track-retainer-hours"),
                )}
              >
                {ui[locale].guide}
              </a>
            )}
            {page.startsWith("/for/") && (
              <>
                <a href={sitePath("/features/prepaid-hours", locale)}>
                  {meta.prepaidHours.label}
                </a>
                <a href={sitePath("/features/invoicing", locale)}>
                  {meta.invoicing.label}
                </a>
                <a href={sitePath("/desktop", locale)}>{m.nav.desktop}</a>
              </>
            )}
            {page !== "/alternatives" && (
              <a href={sitePath("/alternatives", locale)}>
                {meta.alternatives.label}
              </a>
            )}
            {page !== "/european-alternative" && locale !== "es" && (
              <a href={sitePath("/european-alternative", locale)}>
                {m.home.euBadge}
              </a>
            )}
            <a href={sitePath("/privacy", locale)}>{m.footer.privacy}</a>
            <a href={sitePath("/terms", locale)}>{m.footer.terms}</a>
            <a href={REPO_URL}>{m.nav.github}</a>
          </aside>
          <div>
            <Comparison
              locale={locale}
              page={page}
              focus={"focus" in article ? article.focus : undefined}
            />
            {sections.map(([title, ...paragraphs]) => (
              <section key={title}>
                <h2>{title}</h2>
                {paragraphs.map((p) => (
                  <p key={p}>{p}</p>
                ))}
              </section>
            ))}
            {"focus" in article && locale !== "es" && (
              <section>
                <h2>{ui[locale].hostingTitle}</h2>
                <p>{ui[locale].hostingBody}</p>
              </section>
            )}
            {"faq" in article && (
              <section>
                <h2>{m.home.faq.title}</h2>
                <JsonLd
                  data={{
                    "@context": "https://schema.org",
                    "@type": "FAQPage",
                    mainEntity: article.faq.map(([name, text]) => ({
                      "@type": "Question",
                      name,
                      acceptedAnswer: { "@type": "Answer", text },
                    })),
                  }}
                />
                <div className="faq">
                  {article.faq.map(([q, a]) => (
                    <details key={q}>
                      <summary>{q}</summary>
                      <p>{a}</p>
                    </details>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </article>
    </SiteShell>
  );
}
