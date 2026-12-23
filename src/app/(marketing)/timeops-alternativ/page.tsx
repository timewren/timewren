import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { FREE_MAX_SEATS } from "@/lib/billing/plan-caps";
import { FREE_LIMITS, PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "TimeOps alternativ: TimeTrack",
  description:
    "Et alternativ til TimeOps for danske freelancere, med klippekort, indbygget fakturering og opgavehåndtering i ét system.",
  keywords: ["timeops alternativ", "timeops vs timetrack", "tidsregistrering"],
  alternates: { canonical: "/timeops-alternativ" },
};

export default function TimeOpsAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "TimeOps" }}
      hero={{
        title: "Et alternativ til TimeOps, med klippekort og fakturering",
        subtitle:
          "TimeOps er enkel og billig tidsregistrering. TimeTrack har også klippekort, fakturaer og opgaver.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra TimeOps' egne sider på timeops.dk."
      }
      sources={[
        { label: "TimeOps: priser", url: "https://timeops.dk/priser/" },
        {
          label: "TimeOps: funktioner",
          url: "https://timeops.dk/funktioner-i-timeops/",
        },
        {
          label: "TimeOps: integrationer",
          url: "https://timeops.dk/integrationer/",
        },
      ]}
      quickComparison={[
        {
          feature: "Pris for én bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "0 kr., eller fra 44 kr./md. ekskl. moms",
        },
        {
          feature: "Gratis plan",
          us: `Op til ${FREE_MAX_SEATS} brugere`,
          them: "Op til 3 brugere",
        },
        {
          feature: "Klippekort (forudbetalte timer)",
          us: true,
          them: "Ikke nævnt",
        },
        {
          feature: "Fakturaer ud fra timerne",
          us: true,
          them: "Eksport eller integration",
        },
        { feature: "CVR-opslag på kunder", us: true, them: true },
        { feature: "Kan bruges uden CVR-nummer", us: true, them: false },
      ]}
      features={[
        {
          category: "Tidsregistrering",
          items: [
            { name: "Start og stop timeren", us: true, them: true },
            {
              name: "Automatisk registrering på computeren",
              us: "I desktop-appen",
              them: "I desktop-appen",
            },
            { name: "Automatisk afrunding", us: true, them: "Premium" },
            { name: "Browserudvidelse", us: true, them: "Ikke nævnt" },
          ],
        },
        {
          category: "Fakturering",
          items: [
            {
              name: "Klippekort med saldo til kunden",
              us: true,
              them: "Ikke nævnt",
            },
            { name: "Dinero", us: true, them: "Premium" },
            { name: "Billy", us: true, them: "Ikke nævnt" },
            { name: "e-conomic", us: true, them: "Uklart, se kilderne" },
          ],
        },
        {
          category: "Kunder og projekter",
          items: [
            { name: "Opgaver og kanban", us: true, them: "Ikke nævnt" },
            { name: "Kundeportal", us: true, them: "Ikke nævnt" },
            { name: "Rapporter som PDF og CSV", us: true, them: true },
            { name: "Zapier og API", us: true, them: "Premium" },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, listepris",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "0 kr., eller fra 44 kr./md. ekskl. moms",
        savings:
          "TimeOps er billigst. TimeTrack Selvstændig koster mere, men har klippekort, fakturaer og opgaver med.",
      }}
      betterFit={[
        "Du vil kun registrere tid og hente en rapport.",
        "I er et lille hold og vil have den laveste pris pr. bruger.",
        "Prisen er vigtigere end klippekort og fakturering.",
      ]}
      migrationSteps={[
        {
          title: "Eksportér dine data fra TimeOps",
          description: "Hent dine timer som CSV-fil i TimeOps.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "TimeTrack har en import til TimeOps-filer under Integrationer.",
        },
        {
          title: "Forbind dit regnskab",
          description:
            "Forbind Billy eller Dinero, og opret klippekort til dine faste kunder.",
        },
      ]}
      faq={[
        {
          question: "Kan jeg importere data fra TimeOps?",
          answer:
            "Ja. TimeTrack har en import, der læser TimeOps' eksportfiler.",
        },
        {
          question: "Hvorfor er TimeTrack dyrere end TimeOps?",
          answer: `TimeOps er tidsregistrering. TimeTrack Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms og har klippekort, fakturaer, opgaver og kundeportal med. ${FREE_LIMITS}`,
        },
        {
          question: "Hvad er klippekort?",
          answer:
            "Klippekort er forudbetalte timer, som din kunde køber på forhånd. TimeTrack trækker automatisk timerne fra saldoen, når du registrerer tid, og kunden kan se resten i kundeportalen.",
        },
        {
          question: "Har TimeOps e-conomic?",
          answer:
            "Deres prisside nævner en e-conomic-integration i Premium, mens deres integrationsside skriver, at den er på vej. Spørg dem, hvis det er afgørende for dig.",
        },
        {
          question: "Står der en rigtig person bag TimeTrack?",
          answer:
            "Ja. Jeg hedder Mads og bygger og driver TimeTrack selv. Skriver du til mig, svarer jeg, som regel samme dag.",
        },
      ]}
      relatedComparisons={[
        { name: "Intempus alternativ", href: "/intempus-alternativ" },
        { name: "Toggl alternativ", href: "/toggl-alternativ" },
        { name: "Harvest alternativ", href: "/harvest-alternativ" },
      ]}
    />
  );
}
