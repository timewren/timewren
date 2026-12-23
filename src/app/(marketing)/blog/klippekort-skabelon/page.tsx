import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { BlogBreadcrumbs } from "@/components/marketing/Breadcrumbs";
import { FAQAccordion } from "@/components/marketing/FAQAccordion";
import { KlippekortNextStep } from "@/components/marketing/KlippekortNextStep";
import { KlippekortPrisBeregner } from "@/components/marketing/KlippekortPrisBeregner";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import { TemplateDownloads } from "@/components/marketing/TemplateDownloads";
import { ToolUsageTracker } from "@/components/marketing/ToolUsageTracker";
import { Navigation } from "@/components/Navigation";
import { getMarketingUrl } from "@/lib/config";
import { FREE_LIMITS, PLAN_PRICES } from "@/lib/marketing/pricing-copy";

const TITLE = "Klippekort-skabelon til kunder: gratis aftale i Word";
const DESCRIPTION =
  "Gratis klippekort-skabelon til dig, der sælger timer på forhånd: aftale i Word og PDF og et saldoark i Excel. Se, hvad der skal stå, og regn prisen ud.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: { canonical: "/blog/klippekort-skabelon" },
};

const FAQ = [
  {
    question: "Skal der moms på et klippekort?",
    answer:
      "Aftalen og beregneren regner uden moms og viser prisen med 25 % moms ved siden af. Hvornår momsen skal afregnes på forudbetalte timer, afhænger af, hvad kortet kan bruges til. Spørg din revisor, før du sender den første faktura.",
  },
  {
    question: "Hvor længe skal et klippekort gælde?",
    answer:
      "Det bestemmer I selv i aftalen. Skabelonen foreslår 12 måneder og et varsel 30 dage før udløb, så kunden når at bruge timerne.",
  },
  {
    question: "Hvad gør jeg, når alle timer er brugt?",
    answer:
      "Sig det til kunden, før kortet er tomt, og aftal, om der skal købes et nyt, eller om resten afregnes efter timepris. Skriv det gerne ind i aftalen fra starten.",
  },
  {
    question: "Hvad koster klippekort i TimeTrack?",
    answer: `Klippekort er med på alle planer. ${FREE_LIMITS} Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms og har ubegrænset antal kunder.`,
  },
];

export default function KlippekortSkabelonPage() {
  const schema = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: TITLE,
    description: DESCRIPTION,
    author: { "@type": "Person", name: "Mads Holst Jensen" },
    publisher: {
      "@type": "Organization",
      name: "TimeTrack",
      url: "https://timetrack.dk",
    },
    datePublished: "2026-10-11",
    dateModified: "2026-12-22",
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": new URL("/blog/klippekort-skabelon", getMarketingUrl()).href,
    },
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  return (
    <div className="min-h-screen bg-white">
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <Navigation />

      <article className="mx-auto max-w-2xl px-4 py-16 sm:px-6 sm:py-24">
        <header>
          <BlogBreadcrumbs slug="klippekort-skabelon" />
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            Klippekort-skabelon til kunder: gratis aftale i Word
          </h1>
          <p className="mt-4 text-lg text-slate-600">
            Sælger du timer på forhånd, skal både du og kunden vide, hvad
            klippekortet dækker, hvornår det udløber, og hvordan timerne
            trækkes. Her er en skabelon, du kan bruge med det samme.
          </p>
          <div className="mt-4 flex items-center gap-4 text-sm text-slate-500">
            <span>Af Mads Holst Jensen</span>
            <span>11. oktober 2026</span>
            <span>5 min læsetid</span>
          </div>
        </header>

        <section className="mt-8">
          <h2 className="text-xl font-semibold text-tt-blaek">
            Hent gratis skabeloner til klippekort
          </h2>
          <p className="mt-2 mb-4 text-tt-graa">
            Ret aftalen til i Word, eller print PDF&apos;en og udfyld den i
            hånden. Du skal ikke logge ind.
          </p>
          <TemplateDownloads
            keys={["klippekort-aftale", "klippekort-saldo", "klippekort-pdf"]}
          />
        </section>

        <div className="prose-article mt-12 space-y-8 text-slate-700 leading-relaxed">
          <h2 className="text-2xl font-bold text-slate-900">
            Hvad er et klippekort i en virksomhed?
          </h2>
          <p>
            Et klippekort er en pakke timer, som kunden betaler for på forhånd,
            fx 10 eller 20 timer. Hver gang du arbejder for kunden, trækkes
            tiden fra pakken. Når saldoen er ved at være brugt, køber kunden en
            ny pakke.
          </p>
          <p>
            Modellen er udbredt hos webbureauer, IT-konsulenter, designere,
            bogholdere og rådgivere, altså alle, der løser mange små opgaver for
            de samme kunder. Du får pengene før arbejdet, og kunden slipper for
            et nyt tilbud hver gang, der skal rettes noget.
          </p>

          <h2 className="text-2xl font-bold text-slate-900">
            Det skal stå i aftalen
          </h2>
          <p>
            Skabelonen har syv afsnit. De fleste uenigheder om klippekort
            opstår, fordi et af dem mangler:
          </p>
          <ul className="list-disc space-y-2 pl-6">
            <li>
              <strong>Parter:</strong> navn og CVR på begge.
            </li>
            <li>
              <strong>Klippekortet:</strong> antal timer, timepris, samlet pris
              ekskl. moms og gyldighed. 12 måneder er normalt.
            </li>
            <li>
              <strong>Anvendelse og trækning:</strong> hvilke ydelser timerne
              dækker, mindste trækningsenhed (fx 15 minutter), og om transport
              tæller med.
            </li>
            <li>
              <strong>Betaling:</strong> klippekortet faktureres ved indgåelse,
              og timerne kan først bruges, når der er betalt.
            </li>
            <li>
              <strong>Udløb og refusion:</strong> hvad der sker med ubrugte
              timer, og hvor tidligt du varsler kunden.
            </li>
            <li>
              <strong>Øvrige vilkår:</strong> opgaver uden for klippekortet
              kræver en særskilt aftale.
            </li>
            <li>
              <strong>Underskrifter</strong> fra begge parter.
            </li>
          </ul>

          <h2 className="text-2xl font-bold text-slate-900">
            Tre ting, der ofte bliver glemt
          </h2>
          <h3 className="text-xl font-semibold text-slate-900">
            1. Mindste trækningsenhed
          </h3>
          <p>
            Trækker du 5 minutter for en hurtig mail eller et kvarter? Skriv det
            ned. Ellers bliver det kunden, der undrer sig over, hvorfor et
            telefonopkald kostede en halv time.
          </p>
          <h3 className="text-xl font-semibold text-slate-900">
            2. Varsling før udløb
          </h3>
          <p>
            Ubrugte timer, der udløber uden varsel, giver dårlig stemning. Skriv
            i aftalen, at du giver besked, når saldoen er lav, og senest 30 dage
            før udløb. Det er også det bedste tidspunkt at sælge den næste
            pakke.
          </p>
          <h3 className="text-xl font-semibold text-slate-900">
            3. Hvordan kunden ser forbruget
          </h3>
          <p>
            Kunden har betalt på forhånd og vil gerne kunne se, hvad timerne er
            gået til. Aftal, om de får en opgørelse hver måned, når de beder om
            det, eller om de selv kan se saldoen i en kundeportal.
          </p>

          <h2
            id="pris"
            className="scroll-mt-24 text-2xl font-bold text-slate-900"
          >
            Hvad skal klippekortet koste?
          </h2>
          <p>
            Kunden betaler på forhånd, så du kan give lidt rabat uden at tabe på
            det. Skriv din timepris, og se, hvad pakken koster, før du sætter
            tallet ind i aftalen. Tallene bliver i din browser.
          </p>
          <ToolUsageTracker tool="klippekort-prisberegner">
            <KlippekortPrisBeregner />
          </ToolUsageTracker>
          <p>
            Et eksempel: 20 timer til 800 kr. er 16.000 kr. Med 10 procent rabat
            bliver det 14.400 kr. ekskl. moms, altså 720 kr. i timen. Er du i
            tvivl om selve timeprisen, så start med{" "}
            <Link
              href="/timepris-beregner"
              className="text-brand-600 underline hover:text-brand-700"
            >
              timepris-beregneren
            </Link>
            .
          </p>

          <h2 className="text-2xl font-bold text-slate-900">
            Aftalen er det nemme. Saldoen er det svære
          </h2>
          <p>
            Et regneark med timer og restsaldo fungerer for én kunde. Med fem
            kunder og to medarbejdere går det galt: timer bliver ikke trukket,
            saldoen passer ikke, og kunden opdager det før dig.
          </p>
          <p>
            I{" "}
            <Link
              href="/klippekort"
              className="text-brand-600 underline hover:text-brand-700"
            >
              TimeTrack
            </Link>{" "}
            trækkes registreret tid fra kundens klippekort. Du får besked, når
            saldoen er lav, og kunden kan selv se forbrug og restsaldo i
            kundeportalen.
          </p>
          <Shot
            shot={SHOTS.klippekort}
            caption="Klippekort i TimeTrack, med opdigtede testkunder."
          />
          <p>
            Vil du læse mere om modellen, så se{" "}
            <Link
              href="/blog/klippekort-freelancer"
              className="text-brand-600 underline hover:text-brand-700"
            >
              sådan sælger du klippekort
            </Link>{" "}
            og{" "}
            <Link
              href="/blog/klippekort-vs-fastpris"
              className="text-brand-600 underline hover:text-brand-700"
            >
              klippekort eller fastpris
            </Link>
            .
          </p>
        </div>

        <KlippekortNextStep signupRef="klippekort-skabelon" />

        <section className="mt-16">
          <h2 className="mb-6 text-2xl font-bold text-slate-900">
            Spørgsmål og svar
          </h2>
          <FAQAccordion
            items={FAQ.map((f) => ({
              question: f.question,
              answer: <p>{f.answer}</p>,
            }))}
          />
        </section>
      </article>

      <Footer />
    </div>
  );
}
