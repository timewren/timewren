import type { Metadata } from "next";
import Link from "next/link";
import { FeatureRows } from "@/components/marketing/FeatureRows";
import { MonthTimesheet } from "@/components/marketing/MonthTimesheet";
import { mk } from "@/components/marketing/mk";
import { PlanRows, ShotSection } from "@/components/marketing/PlanRows";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import { TemplateDownloads } from "@/components/marketing/TemplateDownloads";
import { FREE_LIMITS, PAID_FROM_LINE } from "@/lib/marketing/pricing-copy";

const TITLE = "Timeseddel-skabelon: gratis i Excel og PDF";
const DESCRIPTION =
  "Hent en gratis timeseddel til en uge i Excel eller som PDF til print. Start, slut og pause pr. dag, og arket regner timerne ud. Ingen login.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/timeseddel-skabelon" },
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
    url: "/timeseddel-skabelon",
    type: "website",
  },
};

/** Et udfyldt eksempel. Timer = slut minus start minus pause. */
const EXAMPLE = [
  ["Mandag", "08.00", "16.00", "30", "7,5"],
  ["Tirsdag", "08.00", "15.30", "30", "7,0"],
  ["Onsdag", "07.30", "16.00", "30", "8,0"],
  ["Torsdag", "08.00", "16.00", "30", "7,5"],
  ["Fredag", "08.00", "14.15", "15", "6,0"],
] as const;
const EXAMPLE_TOTAL = "36,0";

const FAQ = [
  {
    question: "Hvad skal der stå på en timeseddel?",
    answer:
      "Navn, periode, kunde eller projekt, dato, start, slut, pause og timer pr. dag, og en sum for perioden. Skal kunden betale efter den, bør der også stå en kort tekst om, hvad der blev lavet.",
  },
  {
    question: "Hvordan regner jeg timerne ud?",
    answer:
      "Træk start fra slut, og træk pausen fra. Fra 8.00 til 16.00 med 30 minutters pause er 7,5 timer. Minutter laves om til decimaler ved at dele med 60, så 15 minutter er 0,25.",
  },
  {
    question: "Skal en timeseddel skrives under?",
    answer:
      "Det afhænger af, hvad I har aftalt. En underskrift gør det lettere at blive enige, hvis der senere er tvivl om timerne, og derfor er der plads til den på PDF'en.",
  },
  {
    question: "Er en timeseddel nok til loven om registrering af arbejdstid?",
    answer:
      "Arbejdsgivere skal siden 1. juli 2024 have et objektivt, pålideligt og tilgængeligt system, hvor den daglige arbejdstid kan måles. Loven kræver ikke et bestemt program, men medarbejderen skal kunne se sine egne oplysninger, og de skal gemmes i 5 år. Se siden om lovkravet for detaljerne.",
  },
];

export default function TimeseddelSkabelonPage() {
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
    <SEOPageLayout
      title="Timeseddel-skabelon til Excel og print"
      subtitle="Hent timesedlen, og brug den med det samme. Excel-arket regner ugens timer ud, og PDF'en er til at udfylde i hånden."
      showHeroCta={false}
      heroExtra={
        <div className="mt-8 max-w-3xl">
          <TemplateDownloads
            keys={[
              "timeseddel-uge",
              "timeseddel-pdf",
              "timeregistrering-maaned",
            ]}
          />
        </div>
      }
      jsonLd={faqSchema}
      faqItems={FAQ.map((f) => ({
        question: f.question,
        answer: <p>{f.answer}</p>,
      }))}
      relatedLinks={[
        {
          href: "/timeseddel",
          title: "Digital timeseddel",
          description: "Når timesedlen skal udfylde sig selv.",
        },
        {
          href: "/timeregistrering-excel",
          title: "Timeregistrering i Excel",
          description: "Månedsark med kunde, timepris og beløb.",
        },
        {
          href: "/arbejdstimer-beregner",
          title: "Arbejdstimer-beregner",
          description: "Regn timerne ud mellem to klokkeslæt.",
        },
        {
          href: "/timeregistrering-haandvaerker",
          title: "Timeregistrering for håndværkere",
          description: "Timesedlen på telefonen, med kundens kvittering.",
        },
        {
          href: "/tidsregistrering-lovkrav",
          title: "Loven om registrering af arbejdstid",
          description: "Hvad arbejdsgivere skal kunne vise.",
        },
        {
          href: "/skabeloner",
          title: "Alle skabeloner",
          description: "Faktura, klippekort-aftale og tilbud.",
        },
        {
          href: "/pricing",
          title: "Priser",
          description: PAID_FROM_LINE,
        },
      ]}
      ctaTitle="Lad timesedlen udfylde sig selv"
      ctaSubtitle={FREE_LIMITS}
    >
      <section className={mk.section}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <div>
            <h2 className={mk.h2}>Sådan ser den ud, når den er udfyldt</h2>
            <p className={`${mk.body} mt-4`}>
              Du skriver start, slut og pause. Excel-arket regner kolonnen med
              timer og summen ud.
            </p>
          </div>
          <table className="w-full text-left text-[15px] tabular-nums sm:text-[17px]">
            <caption className="sr-only">
              Eksempel på en udfyldt timeseddel for en uge
            </caption>
            <thead>
              <tr className="border-b border-tt-kant">
                {["Dag", "Start", "Slut", "Pause (min)", "Timer"].map((h) => (
                  <th key={h} scope="col" className="py-3 pr-2 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="text-tt-graa">
              {EXAMPLE.map(([day, ...cells]) => (
                <tr key={day} className="border-b border-tt-streg">
                  <th
                    scope="row"
                    className="py-3 pr-2 font-medium text-tt-blaek"
                  >
                    {day}
                  </th>
                  {cells.map((cell, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: faste kolonner
                    <td key={i} className="py-3 pr-2">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-semibold text-tt-blaek">
                <th scope="row" colSpan={4} className="py-3 pr-2">
                  I alt
                </th>
                <td className="py-3 pr-2">{EXAMPLE_TOTAL}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${mk.section} bg-tt-flade`}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <div>
            <h2 className={mk.h2}>En hel måned med datoer</h2>
            <p className={`${mk.body} mt-4`}>
              Vælg måneden i 2027. Filen har en linje pr. dag, og weekender og
              helligdage er markeret.
            </p>
          </div>
          <div className="space-y-4 self-center">
            <MonthTimesheet tool="timeseddel-skabelon" year={2027} />
            <p className={mk.fine}>
              Filen laves i din browser og kan åbnes i Excel. Den kan også
              importeres i TimeTrack, når den er udfyldt. Se{" "}
              <Link href="/arbejdsdage-2027" className={mk.link}>
                arbejdsdage i 2027
              </Link>
              .
            </p>
          </div>
        </div>
      </section>

      <FeatureRows
        title="Det skal stå på timesedlen"
        items={[
          {
            title: "Hvem og hvornår",
            text: "Navn, ugenummer og år. Uden periode kan ingen finde sedlen igen.",
          },
          {
            title: "Kunde eller projekt",
            text: "Arbejder du for flere kunder, så brug en seddel pr. kunde. Så kan den lægges ved fakturaen, som den er.",
          },
          {
            title: "Start, slut og pause",
            text: "Tre tal er nemmere at stå inde for end ét. Pausen skal trækkes fra, hvis den ikke er betalt.",
          },
          {
            title: "Hvad der blev lavet",
            text: "Få ord pr. dag er nok: “Montering af skabe, køkken”. Det sparer dig for spørgsmål om regningen.",
          },
        ]}
      />

      <ShotSection
        title="Når papiret bliver besværligt"
        intro="Med en timer på telefonen eller computeren står dagene der allerede fredag. Ugen kan sendes til kunden eller blive til en faktura uden at blive skrevet af."
        tone="flade"
      >
        <Shot
          shot={SHOTS.uge}
          caption="Ugeoversigten i TimeTrack, med opdigtede testkunder."
        />
      </ShotSection>

      <PlanRows plans={["gratis", "privat", "selvstaendig"]} />
    </SEOPageLayout>
  );
}
