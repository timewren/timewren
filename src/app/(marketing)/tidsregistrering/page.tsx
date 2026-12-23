import type { Metadata } from "next";
import Link from "next/link";
import { mk } from "@/components/marketing/mk";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
} from "@/lib/billing/plan-limits";
import { PLAN_PRICES } from "@/lib/marketing/pricing-copy";

const TITLE = "Tidsregistrering: nemt system til medarbejdere";
const DESCRIPTION =
  "Registrér arbejdstid og timer fra telefon, browser og computer. Check ind og ud, fravær, flex og løneksport til virksomheder. Gratis at starte.";
const LOVBEKENDTGOERELSE = "https://www.retsinformation.dk/eli/lta/2024/982";

export const metadata: Metadata = {
  title: { absolute: `${TITLE} | TimeTrack` },
  description: DESCRIPTION,
  alternates: { canonical: "/tidsregistrering" },
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
    url: "/tidsregistrering",
    type: "article",
  },
};

const STEPS = [
  {
    title: "Vælg, hvordan I registrerer",
    text: "Check ind og ud giver det mest præcise billede. Har I faste arbejdstider, kan normtiden ligge klar, så I kun retter afvigelserne.",
  },
  {
    title: "Aftal, hvem der skal registrere",
    text: "Gennemgå medarbejdergrupperne, før I går i gang. Guiden til lovkravene beskriver, hvem der kan være undtaget.",
  },
  {
    title: "Vælg et system, medarbejderne gider bruge",
    text: "Registreringen skal ske løbende. Et system, der virker på telefonen og i browseren, gør det til et klik i stedet for en opgave.",
  },
  {
    title: "Fortæl medarbejderne, hvad der sker",
    text: "Forklar, hvorfor I registrerer, hvem der kan se data, og hvordan man retter en fejl. Det giver tillid og færre huller.",
  },
];

const FAQ = [
  {
    question: "Kan jeg prøve tidsregistreringen gratis?",
    answer: `Ja. TimeTrack er gratis for op til ${FREE_MAX_SEATS} brugere med ${FREE_MAX_ACTIVE_CLIENTS} kunder. Virksomheder med ansatte kan vælge planen Virksomhed til ${PLAN_PRICES.virksomhed.price} ekskl. moms, ${PLAN_PRICES.virksomhed.extra}.`,
  },
  {
    question: "Er det TimeTrack, der opbevarer registreringerne i 5 år?",
    answer:
      "Nej. Pligten til at opbevare registreringerne i 5 år ligger hos arbejdsgiveren. TimeTrack gemmer registreringerne og historikken over rettelser, så længe kontoen findes, og du kan når som helst hente det hele som én fil. Hent filen, før du lukker kontoen.",
  },
  {
    question: "Hvad er forskellen på tidsregistrering og timeregistrering?",
    answer:
      "Ordene bruges ofte om det samme. Tidsregistrering bruges oftest om arbejdstid, mens timeregistrering typisk handler om timer brugt på kunder og projekter, fx til fakturering.",
  },
];

// To-kolonne-række: overskrift til venstre, indhold til højre.
const row = `${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16`;

export default function TidsregistreringPage() {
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
      title="Tidsregistrering med et system, der er nemt at bruge"
      subtitle="Registrér arbejdstid og timer fra telefon, browser og computer. Virksomheder får check ind og ud, fravær, flex og løneksport."
      jsonLd={faqSchema}
      faqItems={FAQ}
      relatedLinks={[
        {
          href: "/virksomheder",
          title: "TimeTrack til virksomheder",
          description: "Check ind og ud, ferie, fravær og flex.",
        },
        {
          href: "/arbejdstimer-pr-maaned",
          title: "Arbejdstimer pr. måned",
          description: "Normtimer ved fuldtid og deltid.",
        },
        {
          href: "/arbejdsdage-2027",
          title: "Arbejdsdage 2027",
          description: "Arbejdsdage og helligdage måned for måned.",
        },
        {
          href: "/tidsregistrering-lovkrav",
          title: "Lovkrav om tidsregistrering",
          description: "Regler, undtagelser og kilder for arbejdsgivere.",
        },
        {
          href: "/blog/tidsregistrering-lov-danmark",
          title: "Gælder loven for freelancere?",
          description: "Kort svar til selvstændige.",
        },
        {
          href: "/timeregistrering",
          title: "Timeregistrering",
          description: "Timer pr. kunde og projekt til fakturering.",
        },
        {
          href: "/selvstaendig",
          title: "Tidsregistrering for selvstændige",
          description: "Klippekort og faktura ud fra timerne.",
        },
      ]}
      ctaTitle="Prøv tidsregistrering gratis"
      ctaSubtitle={`Start gratis for op til ${FREE_MAX_SEATS} brugere. Virksomheder med ansatte betaler ${PLAN_PRICES.virksomhed.price} (${PLAN_PRICES.virksomhed.extra}) ekskl. moms, uden oprettelsesgebyr.`}
    >
      <section className={mk.section}>
        <div className={mk.wrap}>
          <div className="max-w-3xl rounded-[14px] bg-tt-flade p-6 text-lg leading-relaxed text-tt-blaek sm:p-8">
            <strong>Kort svar:</strong> Med TimeTrack registrerer I arbejdstid
            og timer fra telefon, browser og computer, med historik over
            rettelser og medarbejderens egen adgang.
          </div>
        </div>
      </section>

      <section className={mk.section}>
        <div className={row}>
          <h2 className={mk.h2}>Hvad er tidsregistrering?</h2>
          <div className={`${mk.body} space-y-4`}>
            <p>
              Tidsregistrering betyder, at man noterer, hvor lang tid der bliver
              arbejdet, og ofte også på hvad. For en virksomhed med ansatte er
              det i dag et lovkrav. For selvstændige er det grundlaget for
              fakturaen, og for alle andre er det den nemmeste måde at se, hvor
              tiden faktisk går hen.
            </p>
            <p>
              Man skelner ofte mellem registrering af <em>arbejdstid</em>, altså
              hvornår man arbejder, og registrering af tid på <em>opgaver</em>,
              altså hvad tiden bruges på. Et godt system kan begge dele på én
              gang.
            </p>
          </div>
        </div>
      </section>

      <section className={mk.section}>
        <div className={row}>
          <h2 className={mk.h2}>Hvad siger loven?</h2>
          <div className={`${mk.body} space-y-4`}>
            <p>
              Siden 1. juli 2024 skal arbejdsgivere have et objektivt,
              pålideligt og tilgængeligt system, der måler hver medarbejders
              daglige arbejdstid, og gemme oplysningerne i 5 år (
              <a href={LOVBEKENDTGOERELSE} className={mk.link}>
                arbejdstidslovens § 4 b
              </a>
              ).
            </p>
            <p>
              Læs om undtagelser, hviletid og kilder i guiden til{" "}
              <Link href="/tidsregistrering-lovkrav" className={mk.link}>
                lovkrav om tidsregistrering
              </Link>
              . Er du selvstændig, så se{" "}
              <Link
                href="/blog/tidsregistrering-lov-danmark"
                className={mk.link}
              >
                om loven gælder for freelancere
              </Link>
              .
            </p>
          </div>
        </div>
      </section>

      <section className={mk.section}>
        <div className={row}>
          <h2 className={mk.h2}>Sådan kommer I i gang</h2>
          <ol className="border-t border-tt-streg">
            {STEPS.map((s, i) => (
              <li
                key={s.title}
                className="grid grid-cols-[2rem_1fr] gap-3 border-b border-tt-streg py-5"
              >
                <span className="font-semibold tabular-nums text-tt-gran">
                  {i + 1}.
                </span>
                <div>
                  <p className="font-semibold text-tt-blaek">{s.title}</p>
                  <p className={`${mk.body} mt-1`}>{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className={mk.section}>
        <div className={row}>
          <h2 className={mk.h2}>
            Hvad skal et system til tidsregistrering kunne?
          </h2>
          <div className={mk.body}>
            <ul className="list-disc space-y-2 pl-6">
              <li>Registrering med ét klik fra telefon, browser og computer</li>
              <li>Historik, så rettelser kan spores</li>
              <li>Medarbejderens egen adgang til sine registreringer</li>
              <li>Ferie, fravær og helligdage, så normtiden bliver rigtig</li>
              <li>Godkendelse af timesedler og eksport til løn</li>
              <li>
                Eksport af registreringerne og historikken, så du kan opbevare
                dem i 5 år
              </li>
            </ul>
            <p className="mt-6">
              <Link href="/virksomheder" className={mk.link}>
                TimeTrack til virksomheder
              </Link>{" "}
              har check ind og ud, ferie, fravær, flex, godkendelser og
              løneksport, og medarbejderne kan registrere fra app, browser og
              desktop. Det koster {PLAN_PRICES.virksomhed.price} ekskl. moms,{" "}
              {PLAN_PRICES.virksomhed.extra}. Database og backup i EU.
            </p>
          </div>
        </div>
      </section>

      <section className={mk.section}>
        <div className={row}>
          <h2 className={mk.h2}>Tidsregistrering for selvstændige</h2>
          <p className={mk.body}>
            Præcise timer er forskellen på en faktura, kunden accepterer, og en
            du skal forklare. Med TimeTrack kan du registrere tid pr. kunde og
            projekt, sælge{" "}
            <Link href="/klippekort" className={mk.link}>
              klippekort
            </Link>{" "}
            og sende timerne videre til fakturaen. Du kan starte gratis med op
            til {FREE_MAX_ACTIVE_CLIENTS} kunder.
          </p>
        </div>
      </section>
    </SEOPageLayout>
  );
}
