import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Toggl alternativ: TimeTrack",
  description:
    "Et dansk alternativ til Toggl, med klippekort, dansk fakturering og Billy/Dinero-integration.",
  keywords: [
    "toggl alternativ",
    "toggl vs timetrack",
    "dansk tidsregistrering",
  ],
  alternates: { canonical: "/toggl-alternativ" },
};

export default function TogglAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "Toggl" }}
      hero={{
        title: "Et dansk alternativ til Toggl, med klippekort og Billy",
        subtitle:
          "Toggl er god til tidsregistrering og planlægning på engelsk. TimeTrack har klippekort, dansk fakturering og Billy, Dinero og e-conomic.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra Toggls egne sider på toggl.com. Priserne er listepriser i dollar."
      }
      sources={[
        {
          label: "Toggl: priser og funktioner pr. plan",
          url: "https://toggl.com/pricing",
        },
        { label: "Toggl: funktioner", url: "https://toggl.com/features" },
      ]}
      quickComparison={[
        {
          feature: "Pris for én bruger",
          us: PLAN_PRICES.selvstaendig.price,
          them: "0, 12 eller 24 dollar/md.",
        },
        { feature: "Fakturaer ud fra timerne", us: true, them: true },
        {
          feature: "Klippekort (forudbetalte timer)",
          us: true,
          them: "Ikke nævnt",
        },
        { feature: "Dansk sprog og support", us: true, them: "Ikke nævnt" },
        { feature: "CVR-opslag på kunder", us: true, them: "Ikke nævnt" },
        { feature: "Billy og Dinero", us: true, them: "Ikke nævnt" },
      ]}
      features={[
        {
          category: "Tidsregistrering",
          items: [
            { name: "Start og stop timeren", us: true, them: true },
            { name: "Browserudvidelse", us: true, them: true },
            { name: "Pomodoro-timer", us: true, them: true },
            { name: "Kalender fra Google eller Outlook", us: true, them: true },
          ],
        },
        {
          category: "Fakturering",
          items: [
            { name: "Faktura som PDF", us: true, them: true },
            {
              name: "Beløb beregnet ud fra timepriser",
              us: true,
              them: "Fra Starter",
            },
            {
              name: "Klippekort med saldo til kunden",
              us: true,
              them: "Ikke nævnt",
            },
            {
              name: "Billy, Dinero og e-conomic",
              us: true,
              them: "Ikke nævnt",
            },
          ],
        },
        {
          category: "Kunder og projekter",
          items: [
            { name: "Opgaver og kanban", us: true, them: true },
            {
              name: "Kundens egen adgang",
              us: "Kundeportal",
              them: "Gæsteadgang til projekter",
            },
            {
              name: "Kapacitetsplanlægning",
              us: "Ressourceplan på Team",
              them: "Fra Starter",
            },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, listepris",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "12 dollar/md. (Starter) eller 24 dollar/md. (Premium)",
        savings:
          "Med årsbetaling koster Toggl 9 eller 16 dollar om måneden. Toggl har også en gratis plan til et begrænset antal brugere.",
      }}
      betterFit={[
        "I er et hold, der vil planlægge kapacitet og projekter samme sted som timerne.",
        "I arbejder på engelsk og bruger Jira eller Asana.",
      ]}
      migrationSteps={[
        {
          title: "Eksportér dine data fra Toggl",
          description: "Hent den detaljerede rapport som CSV-fil i Toggl.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "TimeTrack læser Toggls CSV-filer under Integrationer. Kunder, projekter og tidsregistreringer følger med.",
        },
        {
          title: "Forbind dit regnskab",
          description:
            "Forbind Billy eller Dinero, og opret klippekort til dine faste kunder.",
        },
      ]}
      faq={[
        {
          question: "Hvorfor skifte fra Toggl til TimeTrack?",
          answer:
            "Hvis du sælger klippekort eller sender fakturaer gennem Billy eller Dinero. Toggl kan lave en faktura som PDF, men jeg fandt hverken klippekort eller danske regnskabsprogrammer på deres sider.",
        },
        {
          question: "Kan jeg importere mine Toggl-data?",
          answer:
            "Ja. Eksportér timerne som CSV-fil fra Toggl, og indlæs den i TimeTrack. Kunder, projekter og tidsregistreringer følger med.",
        },
        {
          question: "Er TimeTrack lige så hurtig at registrere i?",
          answer:
            "Du starter timeren med ét klik i browseren, i browserudvidelsen eller på telefonen. Prøv det i 30 dage, og se, om det passer til din arbejdsgang.",
        },
        {
          question: "Hvad er klippekort?",
          answer:
            "Klippekort er forudbetalte timer, som din kunde køber på forhånd. TimeTrack trækker automatisk timerne fra saldoen, når du registrerer tid, og kunden kan se resten i kundeportalen.",
        },
      ]}
      relatedComparisons={[
        { name: "Harvest alternativ", href: "/harvest-alternativ" },
        { name: "Clockify alternativ", href: "/clockify-alternativ" },
        { name: "TimeOps alternativ", href: "/timeops-alternativ" },
      ]}
    />
  );
}
