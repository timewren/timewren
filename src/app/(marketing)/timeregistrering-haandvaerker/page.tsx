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
import { FREE_MAX_SEATS } from "@/lib/billing/plan-caps";
import {
  FREE_LIMITS,
  PLAN_PRICES,
  VAT_NOTE,
} from "@/lib/marketing/pricing-copy";

const TITLE = "Timeregistrering for håndværkere: fra timeseddel til faktura";
const DESCRIPTION = `Timer, materialer og kørsel på sagen fra telefonen. Kunden kvitterer for timesedlen, og fakturaen laves ud fra timerne. Gratis for op til ${FREE_MAX_SEATS} brugere.`;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "timeregistrering håndværker",
    "tidsregistrering håndværker",
    "timeseddel håndværker",
    "håndværker app",
    "regningsarbejde",
  ],
  alternates: { canonical: "/timeregistrering-haandvaerker" },
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
    url: "/timeregistrering-haandvaerker",
    type: "website",
  },
};

const FAQ = [
  {
    question: "Er TimeTrack et ordrestyringssystem?",
    answer:
      "Nej. TimeTrack har timer, materialer, kørsel, billeder og kundens kvittering på sagen, men ingen varekataloger fra grossister, intet tilbudsmodul og ingen kvalitetssikring. Har du brug for det, er et ordrestyringssystem som Ordrestyring, Minuba eller Apacta et bedre valg. TimeTrack passer til den lille virksomhed, der vil have timer og materialer fra pladsen til fakturaen uden papir og SMS’er.",
  },
  {
    question: "Hvad koster det for et lille firma?",
    answer: `${FREE_LIMITS} Har du flere kunder, koster Selvstændig ${PLAN_PRICES.selvstaendig.price} for én bruger og Team ${PLAN_PRICES.team.price}, ${PLAN_PRICES.team.extra}. ${VAT_NOTE} Der er intet oprettelsesgebyr.`,
  },
  {
    question: "Skal mine ansattes arbejdstid registreres?",
    answer: `Ja. Siden 1. juli 2024 skal arbejdsgivere i Danmark have et system, der registrerer de ansattes daglige arbejdstid. Planen Virksomhed (${PLAN_PRICES.virksomhed.price} ekskl. moms, ${PLAN_PRICES.virksomhed.extra}) har check ind og ud, ferie, fravær og overtid. Til ren timeregistrering pr. kunde er Team nok.`,
  },
  {
    question: "Kan svenden registrere fra telefonen?",
    answer:
      "Ja. TimeTrack virker i mobilens browser og kan lægges på hjemmeskærmen som en app. Appen til iPhone og iPad ligger i App Store, og Android-appen ligger i Google Play. Man kan starte en timer eller skrive fx “3 timer badeværelse Hansen i dag”.",
  },
  {
    question: "Hvordan dokumenterer jeg regningsarbejde?",
    answer:
      "Registrér tiden på opgaven med en kort beskrivelse hver dag, og tag billeder undervejs. Lad kunden kvittere for timesedlen på telefonen. Så står dato, tekst og godkendelse klar, hvis der kommer spørgsmål til regningen.",
  },
];

const PAINS = [
  {
    title: "Timesedler på papir og i SMS’er",
    text: "Svenden skriver timer på en seddel i bilen eller sender en SMS fredag. Mandag skal nogen tyde det, fordele det på kunder og taste det ind. Det koster tid og giver fejl.",
  },
  {
    title: "“Når du nu alligevel er her…”",
    text: "Bliver ekstraarbejde ikke skrevet ned med det samme, ender det gratis inde i tilbudsprisen.",
  },
  {
    title: "Tilbud uden efterkalkulation",
    text: "Du giver fast pris på et badeværelse. Men holdt timerne? Uden tid på opgaven gætter du igen på det næste tilbud, og det samme hul gentager sig.",
  },
];

export default function TimeregistreringHaandvaerkerPage() {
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
      badge="Til håndværkere"
      title="Timeregistrering for håndværkere"
      subtitle={`Skriv timer, materialer og kørsel på sagen, mens du står på pladsen. Kunden kvitterer på telefonen, og fakturaen laves ud fra timerne. Gratis for op til ${FREE_MAX_SEATS} brugere.`}
      jsonLd={faqSchema}
      faqItems={FAQ.map((f) => ({
        question: f.question,
        answer: <p>{f.answer}</p>,
      }))}
      relatedLinks={[
        {
          href: "/haandvaerker",
          title: "TimeTrack til håndværkere",
          description: "Materialer, kørsel, billeder og underskrift på sagen.",
        },
        {
          href: "/timeseddel-skabelon",
          title: "Timeseddel-skabelon",
          description:
            "Gratis timeseddel i Excel og PDF, hvis du ikke er klar til en app.",
        },
        {
          href: "/timepris-haandvaerker",
          title: "Timepris for håndværkere",
          description: "Regn timeprisen ud fra løn og fakturerbare timer.",
        },
        {
          href: "/virksomheder",
          title: "Lovpligtig tidsregistrering",
          description: "Check ind og ud, ferie og fravær for ansatte.",
        },
      ]}
      ctaTitle="Smid timesedlerne ud"
      ctaSubtitle={FREE_LIMITS}
    >
      <ShotSection
        title="Sagen og timesedlen på telefonen"
        intro="Svenden registrerer på pladsen, og mester ser timerne samme dag. Alt ligger på sagen, så ingen skal samle sedler fredag eftermiddag."
      >
        <div className="grid gap-8 sm:grid-cols-2 lg:max-w-4xl">
          <Shot
            shot={SHOTS.sag}
            caption="Sagen med adresse, materialer og kørsel. Opdigtede testdata."
            framed
            maxWidth={300}
          />
          <Shot
            shot={SHOTS.kvittering}
            caption="Kunden kvitterer for ugens timer med fingeren."
            framed
            maxWidth={300}
          />
        </div>
      </ShotSection>

      <FeatureRows
        title="Her forsvinder håndværkerens timer"
        items={PAINS}
        tone="flade"
      />

      <StepRows
        title="Sådan bruger en lille tømrervirksomhed det"
        steps={[
          {
            title: "Opret kunden",
            text: "Privat, eller med CVR-opslag for erhvervskunder.",
          },
          {
            title: "Lav et projekt for hver opgave",
            text: "“Badeværelse, Hansen” får den faste tilbudspris og et timebudget. “Udskiftning af vinduer, Jensen” er regningsarbejde med timepris.",
          },
          {
            title: "Giv ekstraarbejde sit eget projekt",
            text: "“Hansen, ekstra” drukner ikke i tilbudsprisen, og du kan vise kunden, hvad det kostede.",
          },
          {
            title: "Registrér fra telefonen",
            text: "Med en timer eller en linje tekst. Materialer, kørsel og billeder lægges på sagen.",
          },
          {
            title: "Lav fakturaen ud fra sagen",
            text: (
              <>
                Timer, materialer og kørsel står som linjer med dato. Send den
                til{" "}
                <Link href="/billy" className={mk.link}>
                  Billy
                </Link>{" "}
                eller{" "}
                <Link href="/dinero" className={mk.link}>
                  Dinero
                </Link>
                , eller brug fakturagrundlaget til{" "}
                <Link href="/e-conomic" className={mk.link}>
                  e-conomic
                </Link>
                .
              </>
            ),
          },
        ]}
      />

      <section className={`${mk.section} bg-tt-flade`}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <h2 className={mk.h2}>Eksempel: holdt tilbuddet?</h2>
          <div className={`${mk.body} space-y-4`}>
            <p>
              Et badeværelse er solgt til fast pris. Arbejdslønnen i tilbuddet
              er 25.000 kr. ekskl. moms, regnet ud fra 48 timer. Det svarer til
              521 kr. i timen.
            </p>
            <p>
              Med tiden registreret på opgaven viser det sig, at den tog 61
              timer, fordi gulvet skulle rettes op. Den reelle timepris endte på
              410 kr. Sker det på hvert tredje badeværelse, er det en fejl i
              kalkulen, og næste tilbud kan få et tillæg for gamle gulve.
            </p>
            <p>
              Timebudgettet på projektet viser forbruget undervejs, så du kan
              tage snakken om ekstraarbejde, mens du stadig er på pladsen. Regn
              din egen pris ud i{" "}
              <Link href="/timepris-haandvaerker" className={mk.link}>
                timepris-beregneren til håndværkere
              </Link>
              .
            </p>
          </div>
        </div>
      </section>

      <section className={mk.section}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <h2 className={mk.h2}>Hvad TimeTrack ikke er</h2>
          <div className={`${mk.body} space-y-4`}>
            <p>
              TimeTrack er ikke ordrestyring. Der er ingen varekataloger fra
              grossister og ingen KLS. Har du brug for det, er Ordrestyring,
              Minuba eller Apacta et bedre valg.
            </p>
            <p>
              TimeTrack passer, når I er få mand, og timer og materialer skal
              fra pladsen til fakturaen uden papir. Har du ansatte, skal deres
              arbejdstid registreres efter reglerne fra 1. juli 2024. Det klarer
              planen{" "}
              <Link href="/virksomheder" className={mk.link}>
                Virksomhed
              </Link>{" "}
              med check ind og ud.
            </p>
          </div>
        </div>
      </section>

      <PlanRows
        plans={["gratis", "selvstaendig", "team", "virksomhed"]}
        intro="Materialer, kørsel, billeder og timeseddel er med i alle planer."
        tone="flade"
      />
    </SEOPageLayout>
  );
}
