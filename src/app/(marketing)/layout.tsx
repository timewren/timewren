import type { Metadata } from "next";
import {
  DocumentLayout,
  makeMetadata,
  metadata,
  viewport,
} from "@/components/DocumentLayout";
import { MarketingAnalytics } from "@/components/marketing/MarketingAnalytics";
import { MarketingIntlProvider } from "@/components/marketing/MarketingIntlProvider";
import { brandize } from "@/i18n/brandize";
import { isLocale } from "@/i18n/config";
import { staticMessages } from "@/i18n/static-catalog";
import { smartAppBanner } from "@/lib/app-stores";
import { isMultibrandEnabled } from "@/lib/brands/registry";
import { getRequestBrand } from "@/lib/brands/request";
import { isTimeTrackCloud } from "@/lib/marketing-guard";

export { viewport };

/**
 * Safari på iPhone/iPad tilbyder brandets app øverst på marketingsiderne
 * (Smart App Banner). Kun på Mahopes egne hosts: en selvhostet instans med
 * marketing slået til reklamerer ikke for Mahopes app.
 */
export async function generateMetadata(): Promise<Metadata> {
  const rb = await getRequestBrand();
  if (!rb.host) {
    return isTimeTrackCloud()
      ? { ...metadata, itunes: smartAppBanner("timetrack") }
      : metadata;
  }
  return {
    ...makeMetadata(rb.brand, {
      baseUrl: rb.baseUrl ?? undefined,
      locale: rb.locale ?? undefined,
      noindex: rb.host.key !== "timetrack",
    }),
    itunes: smartAppBanner(rb.host.key),
  };
}

/** Navneområder, som klientkomponenter på marketingsiderne oversætter med. */
const CLIENT_NAMESPACES = ["forms"] as const;

/**
 * Kun klientkomponenternes navneområder, på et udtrykkeligt sprog og læst
 * synkront fra det statiske katalog (staticNamespaces i
 * scripts/i18n/catalogs.json): ingen cookies eller headers, så layoutet
 * forbliver synkront og siderne statiske.
 */
function MarketingIntl({
  locale,
  children,
}: {
  locale: string;
  children: React.ReactNode;
}) {
  const resolved = isLocale(locale) ? locale : "da";
  const messages = brandize(
    Object.fromEntries(
      CLIENT_NAMESPACES.map((ns) => [ns, staticMessages(ns, resolved)]),
    ),
  );
  return (
    <MarketingIntlProvider locale={locale} messages={messages}>
      {children}
    </MarketingIntlProvider>
  );
}

function TimeTrackMarketing({ children }: { children: React.ReactNode }) {
  return (
    <DocumentLayout locale="da">
      <MarketingAnalytics>
        <MarketingIntl locale="da">{children}</MarketingIntl>
      </MarketingAnalytics>
    </DocumentLayout>
  );
}

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Uden flaget: synkron, statisk og præcis som før.
  if (!isMultibrandEnabled()) {
    return <TimeTrackMarketing>{children}</TimeTrackMarketing>;
  }
  return <BrandedMarketingLayout>{children}</BrandedMarketingLayout>;
}

async function BrandedMarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const rb = await getRequestBrand();
  if (!rb.host || rb.host.key === "timetrack") {
    return <TimeTrackMarketing>{children}</TimeTrackMarketing>;
  }
  const locale = rb.locale ?? "en";
  return (
    <DocumentLayout locale={locale} brand={rb.brand} colors={rb.host.colors}>
      <MarketingAnalytics timewren>
        <MarketingIntl locale={locale}>{children}</MarketingIntl>
      </MarketingAnalytics>
    </DocumentLayout>
  );
}
