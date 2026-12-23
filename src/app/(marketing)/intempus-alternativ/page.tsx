import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Intempus alternativ: TimeTrack",
  description:
    "Et alternativ til Intempus for freelancere og konsulenter, med klippekort, enklere brugerflade og lavere pris for én bruger.",
  keywords: [
    "intempus alternativ",
    "intempus vs timetrack",
    "tidsregistrering konsulent",
  ],
  alternates: { canonical: "/intempus-alternativ" },
};

export default function IntempusAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "Intempus" }}
      hero={{
        title: "Et alternativ til Intempus for freelancere, med klippekort",
        subtitle:
          "Intempus er lavet til virksomheder med medarbejdere, løn og overenskomster. TimeTrack er til dig, der sælger dine timer til kunder.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra Intempus' egne sider på intempus.dk."
      }
      sources={[
        {
          label: "Intempus: priser og funktioner pr. pakke",
          url: "https://www.intempus.dk/priser/",
        },
        {
          label: "Intempus: integrationer",
          url: "https://www.intempus.dk/integrationer/",
        },
      ]}
      quickComparison={[
        {
          feature: "Pris pr. bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "72, 125 eller 139 kr./md.",
        },
        { feature: "Oprettelse", us: "0 kr.", them: "Fra 4.900 kr." },
        {
          feature: "Klippekort (forudbetalte timer)",
          us: true,
          them: "Ikke nævnt",
        },
        {
          feature: "Fakturaer ud fra timerne",
          us: true,
          them: "Gennem regnskabsprogram",
        },
        { feature: "Dansk support", us: true, them: true },
        { feature: "Integration til lønsystem", us: "Løneksport", them: true },
      ]}
      features={[
        {
          category: "Tidsregistrering",
          items: [
            { name: "Start og stop i app", us: true, them: true },
            { name: "Browserudvidelse", us: true, them: "Ikke nævnt" },
            { name: "Terminal til at komme og gå", us: false, them: true },
            { name: "Kørsel og udlæg", us: false, them: true },
          ],
        },
        {
          category: "Kunder og projekter",
          items: [
            { name: "Tid på projekter", us: true, them: "Fra Standard" },
            {
              name: "Klippekort med saldo til kunden",
              us: true,
              them: "Ikke nævnt",
            },
            { name: "Kundeportal", us: true, them: "Ikke nævnt" },
          ],
        },
        {
          category: "Integrationer",
          items: [
            { name: "e-conomic", us: true, them: true },
            { name: "Billy og Dinero", us: true, them: "Ikke nævnt" },
            { name: "Business Central", us: false, them: true },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, månedlig betaling",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "72 til 139 kr./md. plus oprettelse",
        savings:
          "Intempus' Basis-pakke koster mindre pr. måned, men har et oprettelsesgebyr fra 4.900 kr. og er lavet til virksomheder med ansatte.",
      }}
      betterFit={[
        "I har medarbejdere på overenskomst og skal have overtid og tillæg beregnet.",
        "I skal registrere materiel, varer eller GPS på byggepladser.",
        "I vil have en terminal, hvor medarbejderne stempler ind og ud.",
      ]}
      migrationSteps={[
        {
          title: "Hent dine timer fra Intempus",
          description:
            "Hent dine timer ud som en CSV-fil. Kan du ikke finde eksporten, så spørg supporten hos Intempus.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "Tryk på Importér CSV på Tid-siden, og vælg, hvilke kolonner der er dato, timer og beskrivelse. Kunde og projekt kan du også vælge.",
        },
        {
          title: "Opret klippekort",
          description:
            "Opret klippekort til de kunder, der køber timer på forhånd, og forbind Billy eller Dinero.",
        },
      ]}
      faq={[
        {
          question: "Er TimeTrack billigere end Intempus?",
          answer: `Det kommer an på pakken. TimeTrack Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms for én bruger uden oprettelsesgebyr. Intempus koster 72, 125 eller 139 kr. pr. bruger om måneden plus oprettelse fra 4.900 kr.`,
        },
        {
          question: "Hvem er Intempus bedst til?",
          answer:
            "Virksomheder med medarbejdere på farten, lønsystem og overenskomster. Sælger du selv dine timer, får du ikke brug for det meste af det.",
        },
        {
          question: "Hvad er klippekort?",
          answer:
            "Klippekort er forudbetalte timer, som din kunde køber på forhånd. TimeTrack trækker automatisk timerne fra saldoen, når du registrerer tid, og kunden kan se resten i kundeportalen.",
        },
        {
          question: "Kan jeg importere data fra Intempus?",
          answer:
            "Har du timerne i en CSV-fil, kan TimeTrack indlæse den. Spørg Intempus' support, hvis du mangler en eksport.",
        },
      ]}
      relatedComparisons={[
        { name: "TimeOps alternativ", href: "/timeops-alternativ" },
        { name: "Timelog alternativ", href: "/timelog-alternativ" },
        { name: "Effihub alternativ", href: "/effihub-alternativ" },
      ]}
    />
  );
}
