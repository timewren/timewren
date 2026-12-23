import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Tidsmester alternativ: TimeTrack til selvstændige og små bureauer",
  description:
    "Tidsmester er til SMV-lønstyring og EU-compliance. TimeTrack er til selvstændige med klippekort, fakturering og kundeoverblik. Find ud af hvad du har brug for.",
  keywords: [
    "tidsmester alternativ",
    "tidsmester vs timetrack",
    "tidsregistrering freelancer",
    "klippekort system",
  ],
  alternates: { canonical: "/tidsmester-alternativ" },
};

export default function TidsmesterAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "Tidsmester" }}
      hero={{
        title: "Tidsmester eller TimeTrack: hvad har du brug for?",
        subtitle:
          "Tidsmester er billig registrering af arbejdstid for virksomheder med ansatte. TimeTrack er til dig, der sælger timer til kunder og sender fakturaer.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra Tidsmesters egne sider på tidsmester.dk."
      }
      sources={[
        {
          label: "Tidsmester: priser og funktioner",
          url: "https://tidsmester.dk/",
        },
      ]}
      quickComparison={[
        {
          feature: "Pris pr. bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "10, 15 eller 30 kr./md.",
        },
        {
          feature: "Klippekort (forudbetalte timer)",
          us: true,
          them: "Ikke nævnt",
        },
        {
          feature: "Fakturaer ud fra timerne",
          us: true,
          them: "Eksport af timer til fakturering",
        },
        { feature: "Tid på kunder og projekter", us: true, them: true },
        { feature: "Check ind og ud", us: "Virksomhed", them: true },
        { feature: "48-timers-reglen", us: "Virksomhed", them: true },
      ]}
      features={[
        {
          category: "Kunder og fakturering",
          items: [
            {
              name: "Klippekort med saldo til kunden",
              us: true,
              them: "Ikke nævnt",
            },
            { name: "Kundeportal", us: true, them: "Ikke nævnt" },
            {
              name: "Billy, Dinero og e-conomic",
              us: true,
              them: "Ikke nævnt",
            },
          ],
        },
        {
          category: "Arbejdstid for ansatte",
          items: [
            { name: "Check ind med QR-kode", us: false, them: true },
            { name: "Fælles tablet som stempelur", us: false, them: true },
            {
              name: "Automatisk registrering efter fast arbejdstid",
              us: "Virksomhed",
              them: true,
            },
            { name: "Eksport til løn", us: "Virksomhed", them: "CSV og PDF" },
          ],
        },
        {
          category: "Værktøjer",
          items: [
            { name: "Browserudvidelse", us: true, them: "Ikke nævnt" },
            {
              name: "App i App Store og Google Play",
              us: true,
              them: "Web-app",
            },
            { name: "API", us: true, them: "Pro" },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, månedlig betaling",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "10 til 30 kr./md.",
        savings:
          "Tidsmester er klart billigst, hvis I kun skal registrere arbejdstid. TimeTrack har kunder, klippekort og fakturering med.",
      }}
      betterFit={[
        "I har ansatte og skal kun opfylde lovkravet om registrering af arbejdstid.",
        "Prisen pr. medarbejder er det vigtigste.",
        "Medarbejderne skal stemple ind på en fælles tablet eller med en QR-kode.",
      ]}
      migrationSteps={[
        {
          title: "Eksportér dine timer fra Tidsmester",
          description: "Hent timerne som CSV-fil i Tidsmester.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "Tryk på Importér CSV på Tid-siden, og vælg, hvilke kolonner der er dato, timer og beskrivelse. Kunde og projekt kan du også vælge.",
        },
        {
          title: "Opret kunder og klippekort",
          description:
            "Tilføj dine kunder med CVR-opslag, og opret klippekort til dem, der køber timer på forhånd.",
        },
      ]}
      faq={[
        {
          question: "Er Tidsmester og TimeTrack konkurrenter?",
          answer:
            "Kun delvist. Tidsmester hjælper virksomheder med ansatte med at registrere arbejdstid efter loven. TimeTrack er bygget til at gøre timer til fakturaer og klippekort.",
        },
        {
          question: "Tidsmester er meget billigere. Hvorfor vælge TimeTrack?",
          answer: `Skal I kun registrere arbejdstid, så vælg Tidsmester. TimeTrack Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms og giver mening, når du har kunder, der skal have en faktura eller et klippekort.`,
        },
        {
          question: "Hvad er klippekort?",
          answer:
            "Klippekort er forudbetalte timer, som din kunde køber på forhånd. TimeTrack trækker automatisk timerne fra saldoen, når du registrerer tid, og kunden kan se resten i kundeportalen.",
        },
        {
          question: "Kan TimeTrack også bruges til lovkravet om arbejdstid?",
          answer:
            "Ja. Planen Virksomhed har check ind og ud, ferie, fravær, flekssaldo og kontrol af 48-timers-reglen.",
        },
        {
          question: "Hvad hvis jeg både har kunder og ansatte?",
          answer:
            "Så kan Virksomhed-planen dække begge dele. Er prisen pr. medarbejder vigtigst, kan I bruge Tidsmester til arbejdstiden og TimeTrack til kundetimerne.",
        },
      ]}
      relatedComparisons={[
        { name: "Timerr alternativ", href: "/timerr-alternativ" },
        { name: "Effihub alternativ", href: "/effihub-alternativ" },
        { name: "TimeOps alternativ", href: "/timeops-alternativ" },
      ]}
    />
  );
}
