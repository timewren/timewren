import { MarketingAnalytics } from "@/components/marketing/MarketingAnalytics";
import "../../[locale]/site.css";
import "./guides.css";
import { Bricolage_Grotesque } from "next/font/google";
import { notFound } from "next/navigation";
import { GUIDES_LOCALES } from "@/lib/brands/timewren-guides";
import { isSiteLocale } from "@/lib/brands/timewren-site";
import { LOCALE_TAGS } from "@/lib/brands/timewren-site-copy";
import { siteViewport } from "@/lib/brands/timewren-site-meta";
import { guideLocales } from "@/lib/timewren-guides/content";

/*
 * Rodlayout for TimeWren-guides (timewren.com/guides): eget <html> med
 * marketingsitets styles. Nås kun via middleware-rewrite
 * (src/lib/brands/timewren-guides.ts). Kun sprog med artikler bygges.
 */

// Brandkittets skrift, selvhostet af Next. Variabel vægt, så 680 som i
// ordmærket virker, og optisk størrelse, så store overskrifter tegnes som i
// brandkittet.
const display = Bricolage_Grotesque({
  subsets: ["latin"],
  axes: ["opsz"],
  display: "swap",
  variable: "--tw-font-display",
});

export const viewport = siteViewport;
export const dynamicParams = false;

export function generateStaticParams() {
  return guideLocales().map((locale) => ({ locale }));
}

export default async function TimewrenGuidesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (
    !isSiteLocale(locale) ||
    !(GUIDES_LOCALES as readonly string[]).includes(locale)
  ) {
    notFound();
  }
  return (
    <html lang={LOCALE_TAGS[locale]} className={display.variable}>
      <body>
        {children}
        <MarketingAnalytics timewren />
      </body>
    </html>
  );
}
