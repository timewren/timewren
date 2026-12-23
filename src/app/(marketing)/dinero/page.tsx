import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { FeatureRows } from "@/components/marketing/FeatureRows";
import { mk } from "@/components/marketing/mk";
import {
  PlanRows,
  ShotSection,
  StepRows,
} from "@/components/marketing/PlanRows";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import {
  FREE_LIMITS,
  PAID_FROM_LINE,
  PLAN_PRICES,
} from "@/lib/marketing/pricing-copy";

const TITLE = "Timeregistrering til Dinero: send timerne som faktura";
const DESCRIPTION =
  "Registrér timer pr. kunde, og send fakturaen til Dinero som kladde eller bogført. Kunder og betalingsstatus hentes fra Dinero. Med på alle planer. Kræver Dinero Pro.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: { canonical: "/dinero" },
};

// Schema-teksten (text) og den viste besvarelse (answer) holdes sammen, så
// FAQPage-markup og synligt indhold ikke glider fra hinanden.
const FAQ: { question: string; text: string; answer?: ReactNode }[] = [
  {
    question: "Hvad koster Dinero-integrationen?",
    text: `Ingenting ekstra. Den er med på alle planer, også Gratis. ${FREE_LIMITS} Selvstændig koster ${PLAN_PRICES.selvstaendig.price} ekskl. moms og har ubegrænset antal kunder. Du skal selv have Dinero Pro, for Dinero giver ikke andre programmer adgang på de øvrige abonnementer.`,
  },
  {
    question: "Bliver fakturaen sendt til kunden med det samme?",
    text: "Kun hvis du vælger det. Som standard bliver den en kladde i Dinero, som du kan se igennem først. Du kan også vælge at bogføre den eller at bogføre og sende den.",
  },
  {
    question: "Kan jeg hente mine kunder fra Dinero?",
    text: "Ja. Når Dinero er forbundet, kan du hente dine kontakter ind som kunder i TimeTrack, så du ikke skal taste navne og CVR-numre igen.",
  },
  {
    question: "Kan TimeTrack se, om fakturaen er betalt?",
    text: "Ja. Slår du automatisk synkronisering til, hentes betalingsstatus fra Dinero, og fakturaen bliver markeret som betalt i TimeTrack.",
  },
  {
    question: "Kan jeg fakturere uden moms gennem Dinero?",
    text: "Fakturaer med 0 % moms skal du sende direkte fra TimeTrack. Fakturaer med dansk moms kan sendes til Dinero.",
  },
  {
    question: "Kan jeg bruge TimeTrack og Dinero uden integrationen?",
    text: "Ja, og så behøver du ikke Dinero Pro. Du kan lave en rapport som PDF eller hente timerne som CSV og bruge dem som bilag til en faktura, du skriver i Dinero.",
    answer: (
      <p>
        Ja, og så behøver du ikke Dinero Pro. Du kan lave en rapport som PDF
        eller hente timerne som CSV og bruge dem som bilag til en faktura, du
        skriver i Dinero. Se også{" "}
        <Link className={mk.link} href="/timeregistrering-til-faktura">
          fra timer til faktura
        </Link>
        .
      </p>
    ),
  },
];

export default function DineroPage() {
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.text },
    })),
  };

  const faqItems = FAQ.map(({ question, text, answer }) => ({
    question,
    answer: answer ?? <p>{text}</p>,
  }));

  const relatedLinks = [
    {
      href: "/blog/dinero-timeregistrering-guide",
      title: "Guide: forbind Dinero trin for trin",
      description: "Opsætning, konto og moms, og hvad der sker bagefter.",
    },
    {
      href: "/timeregistrering-til-faktura",
      title: "Fra timer til faktura",
      description: "Sådan bliver timerne til fakturalinjer.",
    },
    {
      href: "/klippekort",
      title: "Klippekort",
      description: "Faktura, når kunden køber timerne på forhånd.",
    },
    {
      href: "/timeops-alternativ",
      title: "TimeOps eller TimeTrack",
      description: "To programmer, der virker sammen med Dinero.",
    },
    {
      href: "/billy",
      title: "Billy",
      description: "Den samme arbejdsgang med Billy.",
    },
    {
      href: "/pricing",
      title: "Priser",
      description: PAID_FROM_LINE,
    },
  ];

  return (
    <SEOPageLayout
      title="Timeregistrering til Dinero"
      subtitle="Registrér timerne pr. kunde i TimeTrack, og send fakturaen til Dinero, når måneden er slut. Du skal ikke skrive de samme linjer to gange."
      jsonLd={faqSchema}
      faqItems={faqItems}
      relatedLinks={relatedLinks}
      ctaTitle="Send den næste faktura til Dinero"
      ctaSubtitle={FREE_LIMITS}
    >
      <ShotSection
        title="Timerne er allerede fakturalinjer"
        intro="Tryk Fra tidsregistreringer, vælg kunden og perioden, og se linjerne igennem. Derefter sender du fakturaen til Dinero."
      >
        <Shot
          shot={SHOTS.fakturaer}
          caption="Fakturaer i TimeTrack, med opdigtede testkunder."
        />
      </ShotSection>

      <StepRows
        title="Sådan kommer du i gang"
        tone="flade"
        steps={[
          {
            title: "Forbind Dinero",
            text: "Du skal have Dinero Pro. Gå til Indstillinger og Integrationer, vælg Dinero, og log ind hos Dinero. TimeTrack får aldrig din adgangskode.",
          },
          {
            title: "Hent dine kunder",
            text: "Dine kontakter i Dinero kan hentes ind, så navn og CVR er på plads.",
          },
          {
            title: "Registrér tiden",
            text: "Med timeren, fra telefonen eller bagefter. Hver registrering hører til en kunde og et projekt.",
          },
          {
            title: "Lav fakturaen, og send den til Dinero",
            text: "Du vælger, om den skal ligge som kladde, bogføres eller bogføres og sendes til kunden.",
          },
        ]}
      />

      <FeatureRows
        title="Det, Dinero ikke gør for dig"
        intro="Dinero er regnskabet. TimeTrack er arbejdet, før fakturaen bliver til."
        items={[
          {
            title: "Tager tid på opgaven",
            text: "Du ser timer pr. kunde og projekt, også de timer, der ikke skal faktureres.",
          },
          {
            title: "Holder øje med klippekort",
            text: (
              <>
                Har kunden købt timer på forhånd, trækkes tiden fra{" "}
                <Link className={mk.link} href="/klippekort">
                  klippekortet
                </Link>
                . Så får kunden ikke en faktura på timer, der allerede er
                betalt.
              </>
            ),
          },
          {
            title: "Husker, hvad der er faktureret",
            text: "Timer på en faktura bliver mærket, så de ikke kommer med igen næste måned.",
          },
        ]}
      />

      <PlanRows plans={["gratis", "privat", "selvstaendig"]} tone="flade" />
    </SEOPageLayout>
  );
}
