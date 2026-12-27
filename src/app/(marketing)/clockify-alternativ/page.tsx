import type { Metadata } from "next";
import { CompetitorComparisonPage } from "@/components/marketing/CompetitorComparisonPage";
import { FREE_MAX_SEATS } from "@/lib/billing/plan-gate";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

export const metadata: Metadata = {
  title: "Clockify alternativ: TimeTrack",
  description:
    "Et dansk alternativ til Clockify, med klippekort, dansk fakturering og Billy/Dinero-integration.",
  keywords: [
    "clockify alternativ",
    "clockify vs timetrack",
    "dansk tidsregistrering",
  ],
  alternates: { canonical: "/clockify-alternativ" },
};

export default function ClockifyAlternativPage() {
  return (
    <CompetitorComparisonPage
      competitor={{ name: "Clockify" }}
      hero={{
        title: "Et dansk alternativ til Clockify, med klippekort og Billy",
        subtitle:
          "Clockify har en gratis plan og mange funktioner til hold. TimeTrack er på dansk, har klippekort og sender timerne til Billy eller Dinero.",
      }}
      comparedAt={
        "Sammenligningen er lavet 22. december 2026 ud fra Clockifys egne sider på clockify.me. Priserne er listepriser i dollar. Gratisplanen er tjekket igen 27. december 2026."
      }
      sources={[
        {
          label: "Clockify: priser og funktioner pr. plan",
          url: "https://clockify.me/pricing",
        },
        { label: "Clockify: apps", url: "https://clockify.me/apps" },
        {
          label: "Clockifys ejer: ændringer i gratisplanen, april 2026",
          url: "https://cake.com/blog/news/clockify-announces-free-plan-changes/",
        },
      ]}
      quickComparison={[
        {
          feature: "Gratis plan",
          us: `Op til ${FREE_MAX_SEATS} brugere`,
          them: "Op til 5 brugere",
        },
        {
          feature: "Eksport af timer til CSV",
          us: true,
          them: "Fra Basic",
        },
        { feature: "Fakturaer ud fra timerne", us: true, them: "Fra Standard" },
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
            {
              name: "Fakturaer ud fra timerne",
              us: true,
              them: "Fra Standard",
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
            { name: "QuickBooks", us: false, them: "Fra Standard" },
          ],
        },
        {
          category: "Kunder og projekter",
          items: [
            {
              name: "Historik over timepriser",
              us: true,
              them: "Fra Basic",
            },
            { name: "Kundeportal", us: true, them: "Ikke nævnt" },
            {
              name: "Planlægning af medarbejdere",
              us: "Ressourceplan på Team",
              them: "Fra Pro",
            },
          ],
        },
      ]}
      pricingComparison={{
        scenario: "Én bruger, listepris",
        usPrice: PLAN_PRICES.selvstaendig.price,
        themPrice: "0 dollar, eller 6,99 dollar/md. for Standard med fakturaer",
        savings:
          "Clockify er billigst. Med årsbetaling koster Standard 5,49 dollar om måneden. TimeTrack har klippekort og de danske regnskabsprogrammer med.",
      }}
      betterFit={[
        "I er fire eller fem og vil have et gratis værktøj, der kun skal registrere tid.",
        "I arbejder på engelsk og bruger QuickBooks.",
        "I har brug for vagtplaner, GPS eller stempelur på en fælles skærm.",
      ]}
      migrationSteps={[
        {
          title: "Eksportér dine data fra Clockify",
          description:
            "Hent den detaljerede rapport som CSV-fil i Clockify. Det kræver en betalt plan hos Clockify, for på gratisplanen kan rapporter kun hentes som PDF.",
        },
        {
          title: "Importér i TimeTrack",
          description:
            "TimeTrack læser Clockifys CSV-filer under Integrationer. Kunder, projekter og tidsregistreringer følger med.",
        },
        {
          title: "Forbind dit regnskab",
          description:
            "Forbind Billy eller Dinero, og opret klippekort til dine faste kunder.",
        },
      ]}
      faq={[
        {
          question: "Hvorfor betale for TimeTrack, når Clockify er gratis?",
          answer:
            "Skal du kun registrere tid, er Clockifys gratis plan et godt valg, og TimeTrack har også en gratis plan. TimeTrack er til dig, der sælger klippekort, fakturerer på dansk og bruger Billy eller Dinero.",
        },
        {
          question: "Kan jeg importere fra Clockify?",
          answer:
            "Ja, med en CSV-rapport fra Clockify. Den kræver en betalt plan hos Clockify. Kunder, projekter og tidsregistreringer følger med. Siden april 2026 kan gratisplanen kun eksportere rapporter som PDF, og dem kan TimeTrack ikke læse. Gem i så fald en PDF-rapport for hver måned som arkiv, og start i TimeTrack fra en ny måned.",
        },
        {
          question: "Hvad er klippekort?",
          answer:
            "Klippekort er forudbetalte timer, som din kunde køber på forhånd. TimeTrack trækker automatisk timerne fra saldoen, når du registrerer tid, og kunden kan se resten i kundeportalen.",
        },
        {
          question: "Har TimeTrack de samme funktioner som Clockify Pro?",
          answer:
            "Nej, ikke alle. Clockify Pro har blandt andet medarbejderplanlægning, GPS og budgetprognoser. TimeTrack har klippekort, kundeportal, CVR-opslag og Billy, Dinero og e-conomic.",
        },
      ]}
      relatedComparisons={[
        { name: "Toggl alternativ", href: "/toggl-alternativ" },
        { name: "Harvest alternativ", href: "/harvest-alternativ" },
        { name: "Effihub alternativ", href: "/effihub-alternativ" },
      ]}
    />
  );
}
