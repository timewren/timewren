import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Timerr alternativ: TimeTrack",
  description: `Leder du efter et alternativ til Timerr? TimeTrack giver dig klippekort, AI email-to-task og browserudvidelse. Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms, Timerrs Freelancer-plan 199 kr./md.`,
  keywords: [
    "timerr alternativ",
    "timerr vs timetrack",
    "tidsregistrering freelancer",
    "klippekort tidsregistrering",
  ],
  alternates: { canonical: "/timerr-alternativ" },
};

export default function TimerRAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "Timerr" }}
      hero={{
        title: "Leder du efter et alternativ til Timerr?",
        subtitle:
          "Timerr viser dig den tid, ingen betaler for, og din reelle timepris. TimeTrack holder styr på klippekort og gør timerne til fakturaer.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra Timerrs egne sider på timerr.dk. Priserne er ekskl. moms."
      }
      sources={[
        { label: "Timerr: priser og planer", url: "https://timerr.dk/priser" },
        { label: "Timerr: funktioner", url: "https://timerr.dk/funktioner" },
      ]}
      quickComparison={[
        {
          feature: "Pris for én bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "0 eller 199 kr./md.",
        },
        {
          feature: "Klippekort (forudbetalte timer)",
          us: true,
          them: "Ikke nævnt",
        },
        {
          feature: "Fakturaer ud fra timerne",
          us: true,
          them: "Kladder til regnskabsprogram",
        },
        {
          feature: "Billy og Dinero",
          us: true,
          them: "Op til 10 projekter/md. på Core",
        },
        { feature: "CVR-opslag på kunder", us: true, them: true },
        { feature: "Reel timepris pr. kunde", us: true, them: true },
      ]}
      features={[
        {
          category: "Tidsregistrering",
          items: [
            { name: "Start og stop timeren", us: true, them: true },
            { name: "Log tid med tale", us: true, them: "Coach" },
            { name: "Browserudvidelse", us: true, them: "Ikke nævnt" },
            { name: "Pomodoro-timer", us: true, them: "Ikke nævnt" },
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
            { name: "e-conomic", us: true, them: "Ikke nævnt" },
            { name: "Tilbud med buffer fra egne tal", us: false, them: true },
            { name: "Kundeportal", us: true, them: true },
          ],
        },
        {
          category: "AI og automatik",
          items: [
            { name: "Din egen AI-assistent (MCP)", us: true, them: true },
            { name: "API", us: true, them: true },
            { name: "Zapier og Make", us: true, them: "Coach" },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, listepris",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "0 kr. (Core) eller 199 kr./md. (Coach)",
        savings:
          "Timerrs gratis plan er stærk til én person. Skal du sende mere end 10 projekter om måneden til regnskabet, kræver det Coach.",
      }}
      betterFit={[
        "Du arbejder alene og vil se, hvor meget ubetalt tid koster dig.",
        "Du laver tilbud og vil bruge dine egne tal til at sætte prisen.",
        "Du vil have foreslået, hvad du kan ændre for at tjene mere pr. time.",
      ]}
      migrationSteps={[
        {
          title: "Hent dine timer fra Timerr",
          description:
            "Hent dine timer ud som en CSV-fil. Kan du ikke finde eksporten, så spørg supporten hos Timerr.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "Tryk på Importér CSV på Tid-siden, og vælg, hvilke kolonner der er dato, timer og beskrivelse. Kunde og projekt kan du også vælge.",
        },
        {
          title: "Forbind dit regnskab",
          description:
            "Forbind Billy eller Dinero, og opret klippekort til dine faste kunder.",
        },
      ]}
      faq={[
        {
          question: "Har Timerr klippekort?",
          answer:
            "Jeg fandt ikke klippekort på deres sider. I TimeTrack køber kunden timer på forhånd, og hver registrering trækker fra saldoen.",
        },
        {
          question: "Hvad koster TimeTrack og Timerr?",
          answer: `TimeTrack Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms for én bruger. Timerr Core er gratis, og Coach koster 199 kr. om måneden ekskl. moms.`,
        },
        {
          question: "Har TimeTrack Timerrs overblik over ubetalt tid?",
          answer:
            "Delvist. TimeTrack viser fakturerbare og ikke-fakturerbare timer og din reelle timepris pr. kunde. Timerr deler også den ubetalte tid op efter slags og foreslår, hvad du kan ændre.",
        },
        {
          question: "Kan jeg importere data fra Timerr?",
          answer: "Har du timerne i en CSV-fil, kan TimeTrack indlæse den.",
        },
      ]}
      relatedComparisons={[
        { name: "Effihub alternativ", href: "/effihub-alternativ" },
        { name: "TimeOps alternativ", href: "/timeops-alternativ" },
        { name: "Clockify alternativ", href: "/clockify-alternativ" },
      ]}
    />
  );
}
