import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Timelog alternativ: TimeTrack",
  description:
    "Et alternativ til Timelog for danske freelancere, med klippekort, moderne UI og uden bindingsperiode.",
  keywords: [
    "timelog alternativ",
    "timelog vs timetrack",
    "dansk tidsregistrering freelancer",
  ],
  alternates: { canonical: "/timelog-alternativ" },
};

export default function TimelogAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "TimeLog" }}
      hero={{
        title: "Et alternativ til TimeLog for freelancere, med klippekort",
        subtitle: `TimeLog er lavet til konsulenthuse, der styrer projekter, ressourcer og økonomi. TimeTrack er enklere og koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms for én bruger.`,
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra TimeLogs egne sider på timelog.com."
      }
      sources={[
        {
          label: "TimeLog: priser og funktioner pr. plan",
          url: "https://timelog.com/da/priser",
        },
      ]}
      quickComparison={[
        {
          feature: "Pris pr. bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "109, 259 eller 399 kr./md.",
        },
        { feature: "Prøveperiode", us: "30 dage", them: "14 dage" },
        {
          feature: "Forudbetalte timer",
          us: "På alle planer",
          them: "Fra Professional",
        },
        { feature: "Fakturaer ud fra timerne", us: true, them: true },
        { feature: "Regnskabsintegration", us: true, them: "Fra Growth" },
        { feature: "Dansk support", us: true, them: true },
      ]}
      features={[
        {
          category: "Tidsregistrering",
          items: [
            { name: "Web, mobil og computer", us: true, them: true },
            { name: "Registrering i Outlook", us: false, them: true },
            { name: "Browserudvidelse", us: true, them: "Ikke nævnt" },
            { name: "Flex og fravær", us: "Virksomhed", them: true },
          ],
        },
        {
          category: "Projekter og fakturering",
          items: [
            {
              name: "Klippekort med saldo i en kundeportal",
              us: true,
              them: "Ikke nævnt",
            },
            { name: "Gantt-diagram", us: false, them: true },
            {
              name: "Ressourceplanlægning",
              us: "Ressourceplan på Team",
              them: true,
            },
          ],
        },
        {
          category: "Integrationer",
          items: [
            { name: "Billy og Dinero", us: true, them: "Ikke nævnt" },
            { name: "API", us: true, them: "Fra Growth" },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, månedspris",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "109 kr./md. (Starter)",
        savings:
          "Integrationer til regnskab kræver Growth til 259 kr., og forudbetalte serviceaftaler kræver Professional til 399 kr. pr. bruger.",
      }}
      betterFit={[
        "I er et konsulenthus med mange projekter og faste krav til projektøkonomien.",
        "I vil have Gantt-diagrammer, nøgletal og automatiseret fakturering ét sted.",
        "I har flere selskaber eller kontorer i flere lande.",
      ]}
      migrationSteps={[
        {
          title: "Hent dine timer fra TimeLog",
          description:
            "Hent dine timer ud som en CSV-fil. Kan du ikke finde eksporten, så spørg supporten hos TimeLog.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "Tryk på Importér CSV på Tid-siden, og vælg, hvilke kolonner der er dato, timer og beskrivelse. Kunde og projekt kan du også vælge.",
        },
        {
          title: "Opret klippekort",
          description:
            "Opret klippekort til dine faste kunder, og forbind Billy eller Dinero.",
        },
      ]}
      faq={[
        {
          question: "Er TimeTrack en reel konkurrent til TimeLog?",
          answer:
            "Ikke for et større konsulenthus. TimeLog går dybere i projektøkonomi og kan håndtere flere juridiske enheder. For en freelancer eller et lille hold er TimeTrack enklere og billigere.",
        },
        {
          question: "Har TimeLog klippekort?",
          answer:
            "TimeLog har forudbetalte serviceaftaler på Professional-planen. I TimeTrack er klippekort med på alle planer, og kunden kan se saldoen i kundeportalen.",
        },
        {
          question: "Hvor stor er prisforskellen?",
          answer: `TimeLog Starter koster 109 kr. pr. bruger om måneden uden integrationer. TimeTrack Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms og har Billy, Dinero og e-conomic med.`,
        },
        {
          question: "Kan jeg importere fra TimeLog?",
          answer:
            "Har du timerne i en CSV-fil, kan TimeTrack indlæse den. Spørg TimeLogs support, hvis du mangler en eksport.",
        },
      ]}
      relatedComparisons={[
        { name: "Intempus alternativ", href: "/intempus-alternativ" },
        { name: "TimeOps alternativ", href: "/timeops-alternativ" },
        { name: "Harvest alternativ", href: "/harvest-alternativ" },
      ]}
    />
  );
}
