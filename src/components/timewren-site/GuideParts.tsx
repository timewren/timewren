import type { ReactNode } from "react";
import type { Locale } from "@/lib/brands/registry";
import { guidesPath } from "@/lib/brands/timewren-guides";
import { pageLocales, SITE_PAGES, sitePath } from "@/lib/brands/timewren-site";
import type { Guide } from "@/lib/timewren-guides/content";
import { formatGuideDate, GUIDES_UI } from "@/lib/timewren-guides/ui";

/*
 * Byggeklodser til guide-siderne. Klik på de markerede links måles som
 * guide_cta_click (src/lib/umami-events.ts), med slug fra nærmeste
 * [data-guide-slug] og placering fra data-guide-cta.
 */

/** Ét kontekstuelt link til produktet i brødteksten (bruges som <ProductLink> i MDX). */
export function ProductLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a href={href} data-guide-cta="inline">
      {children}
    </a>
  );
}

/** Keep the worked example readable on builds without the calculators. */
export function CalculatorLink({
  tool,
  locale,
  children,
}: {
  tool: "hourly-rate" | "work-hours" | "billable-hours" | "timesheet-template";
  locale: Locale;
  children: ReactNode;
}) {
  const href: string = `/calculators/${tool}`;
  const page = SITE_PAGES.find((path) => path === href);
  if (!page || !pageLocales(page).includes(locale)) return children;
  return <a href={sitePath(page, locale)}>{children}</a>;
}

/** Rolig CTA-boks nederst: Cloud-signup og self-hosting. */
export function GuideCta({ guide }: { guide: Guide }) {
  const { locale, slug } = guide;
  const ui = GUIDES_UI[locale];
  return (
    <aside className="guide-cta" aria-labelledby="guide-cta-title">
      <h2 id="guide-cta-title">{ui.ctaTitle}</h2>
      <p>{ui.ctaText}</p>
      <div className="btn-row">
        <a
          className="btn"
          href={`/register?kilde=${slug}`}
          data-guide-cta="box-signup"
          data-signup-location={slug}
        >
          {ui.ctaCloud}
        </a>
        <a
          className="btn btn-quiet"
          href={sitePath("/self-hosting", locale)}
          data-guide-cta="box-selfhost"
        >
          {ui.ctaSelfHost}
        </a>
      </div>
      <p className="guide-cta-note">{ui.ctaNote}</p>
    </aside>
  );
}

export function GuideMeta({ guide }: { guide: Guide }) {
  const ui = GUIDES_UI[guide.locale];
  const showUpdated = guide.updated !== guide.date;
  return (
    <p className="guide-meta">
      <span>{ui.by} Mads Holst Jensen</span>
      <span>
        {ui.published}{" "}
        <time dateTime={guide.date}>
          {formatGuideDate(guide.date, guide.locale)}
        </time>
      </span>
      {showUpdated ? (
        <span>
          {ui.updated}{" "}
          <time dateTime={guide.updated}>
            {formatGuideDate(guide.updated, guide.locale)}
          </time>
        </span>
      ) : null}
      <span>{ui.readingTime(guide.readingMinutes)}</span>
    </p>
  );
}

export function GuideCard({ guide }: { guide: Guide }) {
  const ui = GUIDES_UI[guide.locale];
  return (
    <li className="guide-card">
      <h3>
        <a href={guidesPath(guide.locale, guide.slug)}>{guide.title}</a>
      </h3>
      <p>{guide.description}</p>
      <p className="guide-card-meta">
        <time dateTime={guide.date}>
          {formatGuideDate(guide.date, guide.locale)}
        </time>
        <span>{ui.readingTime(guide.readingMinutes)}</span>
      </p>
    </li>
  );
}
