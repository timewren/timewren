import "../calculators.css";
import { ArrowRight } from "lucide-react";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/timewren-site/JsonLd";
import { SiteShell } from "@/components/timewren-site/SiteShell";
import { guidesPath } from "@/lib/brands/timewren-guides";
import {
  CALCULATOR_KEYS,
  CALCULATOR_PAGES,
  isSiteLocale,
  pageLocales,
  sitePath,
} from "@/lib/brands/timewren-site";
import {
  calculatorCopy,
  getSiteMessages,
} from "@/lib/brands/timewren-site-copy";
import {
  cloudSignupUrl,
  siteBaseUrl,
  siteMetadata,
} from "@/lib/brands/timewren-site-meta";
import { timewrenTools } from "@/lib/marketing/calculator-source";
import { Calculator } from "../Calculator";

export const revalidate = 300;
export const dynamicParams = false;
type Props = { params: Promise<{ locale: string; slug?: string[] }> };
export function generateStaticParams() {
  return CALCULATOR_PAGES.flatMap((page) =>
    pageLocales(page).map((locale) => ({
      locale,
      slug: page.split("/").slice(2),
    })),
  );
}
async function resolve({ params }: Props) {
  const { locale, slug = [] } = await params;
  const page = CALCULATOR_PAGES.find(
    (p) => p === ["", "calculators", ...slug].join("/"),
  );
  if (!page || !isSiteLocale(locale) || locale === "da") notFound();
  return { locale, page, tool: timewrenTools.find((t) => t === slug[0]) };
}
export async function generateMetadata(props: Props) {
  const { locale, page } = await resolve(props);
  return siteMetadata(page, locale);
}
export default async function Page(props: Props) {
  const { locale, page, tool } = await resolve(props);
  const { ui, pages } = calculatorCopy[locale];
  const { title, description, formula, faq, results } =
    pages[CALCULATOR_KEYS[page]];
  const m = getSiteMessages(locale);
  const links = (
    <nav className="calc-links" aria-label={ui.hub}>
      {CALCULATOR_PAGES.filter((p) => p !== page && p !== "/calculators").map(
        (p) => {
          const copy = pages[CALCULATOR_KEYS[p]];
          return (
            <a key={p} href={sitePath(p, locale)}>
              <strong>{copy.title}</strong>
              {!tool && <span>{copy.description}</span>}
              <ArrowRight aria-hidden="true" />
            </a>
          );
        },
      )}
    </nav>
  );
  return (
    <SiteShell locale={locale} page={page}>
      <article className="wrap calc">
        <header>
          {tool && <a href={sitePath("/calculators", locale)}>{ui.hub}</a>}
          <h1>{title}</h1>
          <p className="lead">{description}</p>
        </header>
        {tool ? (
          <>
            <JsonLd
              data={{
                "@context": "https://schema.org",
                "@type": "WebApplication",
                name: title,
                description,
                url: siteBaseUrl() + sitePath(page, locale),
                inLanguage: locale,
                applicationCategory: "BusinessApplication",
                operatingSystem: "Web",
                offers: { "@type": "Offer", price: 0, priceCurrency: "EUR" },
              }}
            />
            <Calculator
              key={tool}
              tool={tool}
              locale={locale}
              ui={ui}
              results={results}
            >
              <aside className="calc-cloud">
                <p>{tool === "timesheet-template" ? ui.skip : ui.cloud}</p>
                <a
                  className="btn"
                  data-calculator-result=""
                  href={cloudSignupUrl() + "?kilde=" + tool}
                >
                  {ui.tryCloud}
                </a>
                <p>{ui.position}</p>
              </aside>
            </Calculator>
          </>
        ) : (
          links
        )}
        <section>
          <h2>{ui.formula}</h2>
          <p>{formula}</p>
          {tool && <p>{pages.calculators.formula}</p>}
        </section>
        <section>
          <h2>{m.home.faq.title}</h2>
          <JsonLd
            data={{
              "@context": "https://schema.org",
              "@type": "FAQPage",
              mainEntity: faq.map(([name, text]) => ({
                "@type": "Question",
                name,
                acceptedAnswer: { "@type": "Answer", text },
              })),
            }}
          />
          <div className="faq">
            {faq.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>
        {tool ? (
          links
        ) : (
          <p className="calc-more">
            {ui.cloud}
            <a href={cloudSignupUrl()} data-signup-location="calculators">
              {ui.tryCloud}
            </a>
          </p>
        )}
        <p className="calc-more">
          <a href={sitePath("/pricing", locale)}>{m.nav.pricing}</a>
          <a
            href={
              locale === "de"
                ? guidesPath("de", "stundenkontingent-verwalten")
                : guidesPath("en", "billable-hours-tracker")
            }
          >
            {ui.guide}
          </a>
        </p>
      </article>
    </SiteShell>
  );
}
