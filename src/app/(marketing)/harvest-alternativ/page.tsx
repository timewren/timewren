import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { FREE_MAX_SEATS } from "@/lib/billing/plan-caps";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Harvest alternativ: TimeTrack",
  description:
    "Et dansk alternativ til Harvest, med dansk support, klippekort og Billy/Dinero-integration.",
  keywords: [
    "harvest alternativ",
    "harvest vs timetrack",
    "dansk tidsregistrering",
  ],
  alternates: { canonical: "/harvest-alternativ" },
};

export default function HarvestAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "Harvest" }}
      hero={{
        title: "Et dansk alternativ til Harvest, med klippekort og Billy",
        subtitle:
          "Harvest er stærk til fakturaer og budgetter på engelsk. TimeTrack er på dansk og sender timerne til Billy, Dinero eller e-conomic.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra Harvests egne sider på getharvest.com. Priserne er listepriser i dollar."
      }
      sources={[
        { label: "Harvest: priser", url: "https://www.getharvest.com/pricing" },
        {
          label: "Harvest: funktioner",
          url: "https://www.getharvest.com/features",
        },
        {
          label: "Harvest: integrationer",
          url: "https://www.getharvest.com/integrations",
        },
      ]}
      quickComparison={[
        {
          feature: "Pris for én bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "0 eller fra 11 dollar/md.",
        },
        {
          feature: "Gratis plan",
          us: `Op til ${FREE_MAX_SEATS} brugere`,
          them: "1 bruger og 2 projekter",
        },
        { feature: "Fakturaer ud fra timerne", us: true, them: true },
        { feature: "Forudbetalte timer", us: true, them: true },
        { feature: "Dansk sprog og support", us: true, them: "Ikke nævnt" },
        { feature: "Billy og Dinero", us: true, them: "Ikke nævnt" },
      ]}
      features={[
        {
          category: "Tidsregistrering",
          items: [
            { name: "Start og stop timeren", us: true, them: true },
            { name: "Browserudvidelse", us: true, them: "Chrome" },
            { name: "Kalender fra Google eller Outlook", us: true, them: true },
          ],
        },
        {
          category: "Fakturering",
          items: [
            {
              name: "Klippekort med saldo i en kundeportal",
              us: true,
              them: "Ikke nævnt",
            },
            { name: "CVR-opslag på kunder", us: true, them: "Ikke nævnt" },
            {
              name: "Billy, Dinero og e-conomic",
              us: true,
              them: "Ikke nævnt",
            },
            { name: "QuickBooks og Xero", us: false, them: true },
          ],
        },
        {
          category: "Rapporter",
          items: [
            { name: "Rapporter over timer og projekter", us: true, them: true },
            {
              name: "Tilpassede rapporter",
              us: "Virksomhed",
              them: "Op til 4, ubegrænset på Enterprise",
            },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, listepris",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "Fra 11 dollar/md. (Teams)",
        savings:
          "Med årsbetaling koster Teams fra 9 dollar om måneden. Harvest skriver, at ekstra fakturaer, projekter og kunder afregnes efter forbrug.",
      }}
      betterFit={[
        "Du fakturerer udenlandske kunder og vil have betaling med Stripe direkte fra fakturaen.",
        "I bruger QuickBooks eller Xero.",
        "I vil følge budget, omkostninger og overskud på større projekter.",
      ]}
      migrationSteps={[
        {
          title: "Eksportér dine data fra Harvest",
          description:
            "Hent den detaljerede tidsrapport som CSV-fil i Harvest.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "TimeTrack læser Harvests CSV-filer under Integrationer. Kunder, projekter og tidsregistreringer følger med.",
        },
        {
          title: "Forbind dit regnskab",
          description:
            "Forbind Billy eller Dinero, og opret klippekort til dine faste kunder.",
        },
      ]}
      faq={[
        {
          question: "Hvorfor skifte fra Harvest til TimeTrack?",
          answer:
            "Hvis du fakturerer på dansk og vil have timerne over i Billy, Dinero eller e-conomic uden at taste dem igen. Kunden kan også selv følge sit klippekort i kundeportalen.",
        },
        {
          question: "Har Harvest også klippekort?",
          answer:
            "Harvest har det, de kalder Prepaid Hour Packages, hvor timerne trækkes fra en forudbetalt saldo. I TimeTrack kan kunden desuden se saldoen i en kundeportal på dansk.",
        },
        {
          question: "Kan jeg importere fra Harvest?",
          answer:
            "Ja. Eksportér timerne som CSV-fil fra Harvest, og indlæs den i TimeTrack. Kunder, projekter og tidsregistreringer følger med.",
        },
        {
          question: "Hvad koster TimeTrack i forhold til Harvest?",
          answer: `Harvest har en gratis plan til én bruger og to projekter, og Teams koster fra 11 dollar pr. bruger om måneden. TimeTrack Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms for én bruger.`,
        },
        {
          question: "Hvad er klippekort?",
          answer:
            "Klippekort er forudbetalte timer, som din kunde køber på forhånd. TimeTrack trækker automatisk timerne fra saldoen, når du registrerer tid, og kunden kan se resten i kundeportalen.",
        },
      ]}
      relatedComparisons={[
        { name: "Toggl alternativ", href: "/toggl-alternativ" },
        { name: "Clockify alternativ", href: "/clockify-alternativ" },
        { name: "Intempus alternativ", href: "/intempus-alternativ" },
      ]}
    />
  );
}
