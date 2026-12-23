import type { Metadata } from "next";
import Link from "next/link";
import { ArbejdstimerBeregner } from "@/components/marketing/ArbejdstimerBeregner";
import { CampaignLink } from "@/components/marketing/CampaignLink";
import { FeatureRows } from "@/components/marketing/FeatureRows";
import { MonthlyWorkHours } from "@/components/marketing/MonthlyWorkHours";
import { mk } from "@/components/marketing/mk";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { ToolLeadCapture } from "@/components/marketing/ToolLeadCapture";
import { ToolUsageTracker } from "@/components/marketing/ToolUsageTracker";
import { appLinkHref } from "@/lib/config";
import { CALCULATOR_LINKS } from "@/lib/marketing/calculator-links";
import { calculatorSchema } from "@/lib/marketing/calculator-schema";
import { formatDecimaltimer } from "@/lib/marketing/tidsomregning";

const TITLE = "Beregn arbejdstimer for dag- og nattevagter";
const DESCRIPTION =
  "Kl. 8–16 med en halv times pause giver 7,5 timer. Indtast start, slut og pause, og se arbejdstiden i timer og minutter, også for nattevagter.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/arbejdstimer-beregner" },
  openGraph: {
    images: [
      `/api/og?badge=Gratis%20beregner&title=${encodeURIComponent(TITLE)}`,
    ],
    title: TITLE,
    description: DESCRIPTION,
    url: "/arbejdstimer-beregner",
    type: "website",
  },
};

const FAQ = [
  {
    question: "Hvordan beregner jeg arbejdstimer?",
    answer:
      "Indtast start- og sluttid, og træk eventuel pause fra. Beregneren viser automatisk antal timer som decimaltal og i formatet timer:minutter.",
  },
  {
    question: "Hvad er forskellen på brutto- og nettotimer?",
    answer:
      "Bruttotimer er den samlede tid fra start til slut. Nettotimer er efter fradrag af pauser. Det er nettotimerne, der typisk faktureres.",
  },
  {
    question: "Hvordan omregner jeg timer til decimal?",
    answer:
      "Divider minutter med 60. Fx giver 7 timer og 30 minutter 7,50 timer som decimaltal. Beregneren gør det automatisk.",
  },
  {
    question: "Virker beregneren for natarbejde?",
    answer:
      "Ja. Hvis sluttiden er tidligere end starttiden (fx 22:00 til 06:00), beregnes det som natarbejde hen over midnat.",
  },
];

export default function ArbejdstimerBeregnerPage() {
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  const relatedLinks = [
    {
      href: "/timeseddel-skabelon",
      title: "Timeseddel-skabelon",
      description: "Gratis timeseddel i Excel og PDF.",
    },
    {
      href: "/online-stopur",
      title: "Online stopur",
      description: "Start et stopur med et klik.",
    },
    {
      href: "/ugentlig-timerapport",
      title: "Ugentlig timerapport",
      description: "Gratis timeseddel-skabelon.",
    },
    {
      href: "/timepris-beregner",
      title: "Timepris-beregner",
      description: "Beregn din freelance timepris.",
    },
    {
      href: "/arbejdstimer-pr-maaned",
      title: "Arbejdstimer pr. måned",
      description: "Se månedens norm ved fuldtid og deltid med helligdage.",
    },
    {
      href: "/overarbejde-beregner",
      title: "Beregn overarbejde",
      description: "Sammenlign dine timer med den aftalte norm.",
    },
    {
      href: "/afrunding-af-timer",
      title: "Afrund timer til fakturaen",
      description: "Rund en registrering op til fx nærmeste kvarter.",
    },
    ...CALCULATOR_LINKS,
  ];

  return (
    <SEOPageLayout
      title="Beregn arbejdstimer med pause"
      showHeroCta={false}
      subtitle="Beregn arbejdstimer mellem to tidspunkter med pausefradrag. Gratis og uden login."
      jsonLd={[
        faqSchema,
        calculatorSchema("/arbejdstimer-beregner", TITLE, DESCRIPTION),
      ]}
      faqItems={FAQ}
      relatedLinks={relatedLinks}
      relatedTitle="Relaterede værktøjer"
      relatedSubtitle="Andre gratis værktøjer til timeregistrering:"
      ctaTitle="Lad timeren regne for dig"
      ctaSubtitle="Start en timer, så regner TimeTrack timerne ud for dig, med pauser trukket fra."
    >
      <section className="pb-12 sm:pb-16">
        <div className={mk.wrap}>
          <ToolUsageTracker tool="arbejdstimer-beregner">
            <ArbejdstimerBeregner />
          </ToolUsageTracker>
          <p className={`${mk.body} mt-4`}>
            Fra kl. 8 til 16 med 30 minutters pause arbejder du 7 timer og 30
            minutter (7,5 timer).
          </p>
          <table className="mt-4 w-full max-w-md text-left text-sm tabular-nums">
            <caption className="pb-2 text-left font-semibold">
              Arbejdstid fra kl. 8 til 16
            </caption>
            <thead>
              <tr>
                <th scope="col">Pause</th>
                <th scope="col">Arbejdstid</th>
                <th scope="col" className="text-right">
                  Decimaltimer
                </th>
              </tr>
            </thead>
            <tbody>
              {[15, 30, 45, 60].map((pause) => (
                <tr key={pause} className="border-t border-tt-streg">
                  <th scope="row" className="py-2 font-normal">
                    {pause} min
                  </th>
                  <td>7 t {60 - pause} min</td>
                  <td className="text-right">
                    {formatDecimaltimer(8 - pause / 60)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={`${mk.fine} mt-2`}>
            <Link href="/arbejdstimer-pr-maaned" className={mk.link}>
              Beregn dine normtimer pr. måned
            </Link>{" "}
            eller se tabellen for{" "}
            <a href="#timer-2026" className={mk.link}>
              2026
            </a>{" "}
            eller{" "}
            <a href="#timer-2027" className={mk.link}>
              2027
            </a>
            .
          </p>
        </div>
      </section>

      <div className={`${mk.wrap} pb-12 sm:pb-16`}>
        <MonthlyWorkHours year={2026} />
        <MonthlyWorkHours year={2027} />
        <p className={`${mk.fine} mt-4 max-w-4xl`}>
          Normerne fordeler ugetimerne ligeligt på mandag til fredag og trækker
          helligdage på hverdage fra. * Grundlovsdag, juleaftensdag og
          nytårsaftensdag er med i normen, når de falder på en hverdag.{" "}
          <Link href="/arbejdsdage-2027" className={mk.link}>
            Se arbejdsdage og helligdage i 2027
          </Link>
          .
        </p>
      </div>

      <section className="pb-12 sm:pb-16">
        <div className={mk.wrap}>
          <p className={mk.body}>
            Skal tiden gemmes på en kunde eller opgave?{" "}
            <CampaignLink
              data-signup-location="tool_text"
              href={appLinkHref("/register?kilde=arbejdstimer-beregner")}
              className={mk.link}
            >
              Prøv timeren i TimeTrack
            </CampaignLink>
            .
          </p>
          <p className={`${mk.fine} mt-2`}>
            Læs om{" "}
            <Link href="/" className={mk.link}>
              tidsregistrering med TimeTrack
            </Link>{" "}
            eller om{" "}
            <Link href="/tidsregistrering-lovkrav" className={mk.link}>
              kravene til registrering af arbejdstid
            </Link>
            .
          </p>
          <ToolLeadCapture tool="arbejdstimer-beregner" />
        </div>
      </section>

      <FeatureRows
        title="Når du slipper for at regne selv"
        intro="TimeTrack registrerer timerne, mens du arbejder, så du ikke skal regne dem ud bagefter."
        items={[
          {
            title: "Timer med pause",
            text: "Start en timer, sæt den på pause, og stop den, når du er færdig. Pausen tæller ikke med i timerne.",
          },
          {
            title: "Rapport pr. uge og måned",
            text: "Se timerne samlet pr. uge, måned eller projekt, og hent dem som CSV.",
          },
          {
            title: "Fakturagrundlag pr. kunde",
            text: "Timerne kan bruges som fakturagrundlag, så du ikke skal samle dem bagefter.",
          },
        ]}
      />
    </SEOPageLayout>
  );
}
