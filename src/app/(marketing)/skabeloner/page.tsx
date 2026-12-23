import type { Metadata } from "next";
import { mk } from "@/components/marketing/mk";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { TemplateDownloads } from "@/components/marketing/TemplateDownloads";
import { ToolLeadCapture } from "@/components/marketing/ToolLeadCapture";
import { FREE_LIMITS } from "@/lib/marketing/pricing-copy";
import {
  TEMPLATE_KEYS,
  TEMPLATES,
  type TemplateKey,
} from "@/lib/marketing/templates";

const GROUPS: { title: string; text: string; keys: TemplateKey[] }[] = [
  {
    title: "Timer og timesedler",
    text: "Til ugen, måneden og den seddel, kunden skal skrive under på.",
    keys: ["timeseddel-uge", "timeseddel-pdf", "timeregistrering-maaned"],
  },
  {
    title: "Klippekort",
    text: "Aftalen, når kunden køber timer på forhånd, og et ark, der holder styr på saldoen.",
    keys: ["klippekort-aftale", "klippekort-saldo", "klippekort-pdf"],
  },
  {
    title: "Tilbud og faktura",
    text: "Fra aftalen om opgaven til regningen med dansk moms.",
    keys: ["tilbud-skabelon", "faktura-skabelon"],
  },
];

export const metadata: Metadata = {
  title: "Gratis skabeloner til freelancere: timeseddel, faktura, tilbud",
  description:
    "Hent gratis skabeloner i Excel, Word og PDF: timeseddel, månedsark, klippekort-aftale med saldoark, faktura med dansk moms og tilbud. Ingen login.",
  alternates: { canonical: "/skabeloner" },
  openGraph: {
    title: "Gratis skabeloner til freelancere",
    description:
      "Timeseddel, timeregistrering, faktura, klippekort-aftale og tilbud. Download frit, ingen login.",
    url: "/skabeloner",
    type: "website",
    images: [
      {
        url: "/api/og?badge=Gratis%20downloads&title=Skabeloner%20til%20freelancere&subtitle=Timeseddel%2C%20faktura%2C%20klippekort-aftale%20og%20tilbud",
        width: 1200,
        height: 630,
      },
    ],
  },
};

export default function SkabelonerPage() {
  const itemListSchema = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "Gratis skabeloner til freelancere",
    itemListElement: TEMPLATE_KEYS.map((key, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: TEMPLATES[key].title,
    })),
  };

  return (
    <SEOPageLayout
      badge="Gratis downloads, ingen login"
      title="Skabeloner til freelancere"
      subtitle="Timeseddel, klippekort-aftale, faktura og tilbud i Excel, Word og PDF. Hent filen, og ret den til, som du vil."
      jsonLd={itemListSchema}
      relatedLinks={[
        {
          href: "/vaerktoejer",
          title: "Alle gratis værktøjer",
          description: "Beregnere, timere og tests til freelancere.",
        },
        {
          href: "/timeseddel-skabelon",
          title: "Timeseddel-skabelon",
          description: "Eksempel, felter og en fil med hele måneden.",
        },
        {
          href: "/faktura-skabelon",
          title: "Faktura i browseren",
          description: "Udfyld fakturaen på siden, og gem den som PDF.",
        },
        {
          href: "/timeregistrering-excel",
          title: "Timeregistrering i Excel",
          description: "Sådan bruger du månedsarket.",
        },
        {
          href: "/blog/klippekort-skabelon",
          title: "Klippekort-skabelon",
          description:
            "Hvad der skal stå i aftalen, og hvad kortet skal koste.",
        },
        {
          href: "/klippekort",
          title: "Klippekort i TimeTrack",
          description: "Når saldoen skal passe sig selv.",
        },
      ]}
      ctaTitle="Når skabelonen ikke er nok længere"
      ctaSubtitle={`I TimeTrack bliver timerne til timeseddel, klippekort-saldo og faktura uden at blive skrevet af. ${FREE_LIMITS}`}
    >
      <section className={mk.section}>
        <div className={`${mk.wrap} space-y-16`}>
          {GROUPS.map((group) => (
            <div
              key={group.title}
              className="grid gap-6 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0"
            >
              <div>
                <h2 className="text-2xl font-bold tracking-[-0.02em]">
                  {group.title}
                </h2>
                <p className={`${mk.body} mt-3`}>{group.text}</p>
              </div>
              <TemplateDownloads keys={group.keys} showPages />
            </div>
          ))}
          <ToolLeadCapture tool="skabeloner" />
        </div>
      </section>
    </SEOPageLayout>
  );
}
