import { MarketingAnalytics } from "@/components/marketing/MarketingAnalytics";
import "./site.css";
import { Bricolage_Grotesque } from "next/font/google";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/timewren-site/JsonLd";
import { organizationJsonLd } from "@/lib/brands/timewren-jsonld";
import { isSiteLocale, SITE_LOCALES } from "@/lib/brands/timewren-site";
import { LOCALE_TAGS } from "@/lib/brands/timewren-site-copy";
import { siteViewport } from "@/lib/brands/timewren-site-meta";

/*
 * Rodlayout for TimeWrens marketingsite (timewren.com). Egen rutegruppe med
 * eget <html>, så TimeTracks (marketing)-layout og appens styles ikke berøres.
 * Siderne nås kun via middleware-rewrite (src/lib/brands/timewren-site.ts) og
 * bygges statisk pr. sprog; priser og host-konfiguration fornyes med ISR.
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
  return SITE_LOCALES.map((locale) => ({ locale }));
}

export default async function TimewrenSiteLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isSiteLocale(locale)) notFound();
  return (
    <html lang={LOCALE_TAGS[locale]} className={display.variable}>
      <body>
        <JsonLd data={organizationJsonLd()} />
        {children}
        <MarketingAnalytics />
      </body>
    </html>
  );
}
