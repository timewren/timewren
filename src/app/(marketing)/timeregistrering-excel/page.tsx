import type { Metadata } from "next";
import Link from "next/link";
import { FeatureRows } from "@/components/marketing/FeatureRows";
import { mk } from "@/components/marketing/mk";
import {
  PlanRows,
  ShotSection,
  StepRows,
} from "@/components/marketing/PlanRows";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import { TemplateDownloads } from "@/components/marketing/TemplateDownloads";
import { FREE_LIMITS, PAID_FROM_LINE } from "@/lib/marketing/pricing-copy";

const TITLE = "Timeregistrering i Excel: gratis skabelon";
const DESCRIPTION =
  "Hent et gratis Excel-ark til timeregistrering. Skriv kunde, opgave, timer og timepris, så regner arket beløb og totaler ud. Ingen login.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/timeregistrering-excel" },
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
    url: "/timeregistrering-excel",
    type: "website",
  },
};

const FAQ = [
  {
    question: "Er Excel-arket gratis?",
    answer:
      "Ja. Du henter filen direkte, uden login og uden at skrive din mail. Den kan også åbnes i Google Sheets, LibreOffice og Numbers.",
  },
  {
    question: "Hvordan skriver jeg halve timer og minutter i Excel?",
    answer:
      "Som decimaltal: 1 time og 30 minutter er 1,5, og 1 time og 45 minutter er 1,75. Del minutterne med 60. Skriver du 1:45, læser Excel det som et klokkeslæt, og så passer beløbet ikke.",
  },
  {
    question: "Kan jeg tage timerne med fra Excel til TimeTrack?",
    answer:
      "Ja. Gem arket som “CSV UTF-8” i Excel, og vælg Importér CSV på siden Tid. TimeTrack finder selv kolonnerne Dato, Timer, Beskrivelse, Projekt og Kunde. Hver linje skal have en beskrivelse for at komme med.",
  },
  {
    question: "Kan jeg få timerne ud i Excel igen?",
    answer:
      "Ja. Du kan altid eksportere dine timer som CSV og åbne filen i Excel. Det gælder også på Gratis.",
  },
];

export default function TimeregistreringExcelPage() {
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
      title="Timeregistrering i Excel"
      subtitle="Hent et gratis ark, hvor du skriver kunde, opgave, timer og timepris. Arket regner beløbene ud og lægger måneden sammen."
      showHeroCta={false}
      heroExtra={
        <div className="mt-8 max-w-3xl">
          <TemplateDownloads
            keys={["timeregistrering-maaned", "timeseddel-uge"]}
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
          href: "/timeseddel-skabelon",
          title: "Timeseddel-skabelon",
          description: "Ugeseddel i Excel og PDF, også til print.",
        },
        {
          href: "/minutter-til-timer",
          title: "Minutter til timer",
          description: "Regn minutter om til det decimaltal, Excel skal bruge.",
        },
        {
          href: "/blog/excel-til-timerapport",
          title: "Fra Excel til timerapport",
          description: "Sådan laver du en rapport, kunden kan læse.",
        },
        {
          href: "/skabeloner",
          title: "Alle skabeloner",
          description: "Faktura, klippekort-aftale og tilbud.",
        },
        {
          href: "/gratis-tidsregistrering",
          title: "Gratis tidsregistrering",
          description: "Hvad der er med uden betaling.",
        },
        {
          href: "/pricing",
          title: "Priser",
          description: PAID_FROM_LINE,
        },
      ]}
      ctaTitle="Slip for at samle arket hver måned"
      ctaSubtitle={FREE_LIMITS}
    >
      <StepRows
        title="Sådan bruger du arket"
        steps={[
          {
            title: "Skriv én linje pr. opgave pr. dag",
            text: "Dato, kunde, projekt og en kort beskrivelse. Det er beskrivelsen, kunden spørger til, når fakturaen kommer.",
          },
          {
            title: "Skriv timerne som decimaltal",
            text: (
              <>
                1 time og 45 minutter er 1,75. Er du i tvivl, så brug{" "}
                <Link href="/minutter-til-timer" className={mk.link}>
                  omregneren fra minutter til timer
                </Link>
                .
              </>
            ),
          },
          {
            title: "Sæt timeprisen",
            text: "Arket ganger timer og timepris og lægger måneden sammen nederst. 1,75 timer til 800 kr. giver 1.400 kr. ekskl. moms.",
          },
          {
            title: "Gem en kopi pr. måned",
            text: "Så kan en formel, der bliver overskrevet i marts, ikke ødelægge februar.",
          },
        ]}
      />

      <FeatureRows
        title="Hvornår er Excel nok?"
        tone="flade"
        items={[
          {
            title: "Én eller to kunder",
            text: "Så er et ark fint. Du kan se det hele på én side, og fakturaen er hurtig at skrive.",
          },
          {
            title: "Flere kunder på samme dag",
            text: "Så bliver timerne skrevet bagefter, efter hukommelsen. Det er her, de små opgaver bliver væk.",
          },
          {
            title: "Forudbetalte timer",
            text: (
              <>
                Saldoen skal passe, hver gang der er brugt et kvarter. Hent{" "}
                <Link href="/blog/klippekort-skabelon" className={mk.link}>
                  saldoarket til klippekort
                </Link>
                , eller lad{" "}
                <Link href="/klippekort" className={mk.link}>
                  klippekortet i TimeTrack
                </Link>{" "}
                trække timerne selv.
              </>
            ),
          },
          {
            title: "Fakturaer hver måned",
            text: "Når du flytter de samme linjer fra ark til faktura hver måned, er det tid til et program, der gør det.",
          },
        ]}
      />

      <ShotSection
        title="De samme kolonner, uden formler"
        intro="Dato, kunde, projekt, beskrivelse og timer er de samme i TimeTrack. Forskellen er, at timeren skriver linjen for dig, og at fakturaen laves ud fra den."
      >
        <Shot
          shot={SHOTS.tid}
          caption="Tidsregistreringen i TimeTrack, med opdigtede testkunder."
        />
      </ShotSection>

      <StepRows
        title="Tag dine timer med fra Excel"
        tone="flade"
        steps={[
          {
            title: "Opret en gratis konto",
            text: "Det kræver hverken betalingskort eller en plan.",
          },
          {
            title: "Gem arket som CSV",
            text: "Vælg Gem som, og derefter “CSV UTF-8”, så æ, ø og å kommer rigtigt med.",
          },
          {
            title: "Vælg Importér CSV på siden Tid",
            text: "TimeTrack genkender kolonnerne Dato, Timer, Beskrivelse, Projekt og Kunde. Du ser linjerne, før de bliver gemt.",
          },
        ]}
      />

      <PlanRows plans={["gratis", "privat", "selvstaendig"]} />
    </SEOPageLayout>
  );
}
