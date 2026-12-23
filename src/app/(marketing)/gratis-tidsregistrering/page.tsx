import type { Metadata } from "next";
import Link from "next/link";
import { FeatureRows } from "@/components/marketing/FeatureRows";
import { mk } from "@/components/marketing/mk";
import { ShotSection } from "@/components/marketing/PlanRows";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
  PRIVAT_MAX_ACTIVE_CLIENTS,
} from "@/lib/billing/plan-limits";
import {
  PLAN_PRICES,
  TRIAL_DAYS,
  VAT_NOTE,
} from "@/lib/marketing/pricing-copy";

const TITLE = "Gratis tidsregistrering: uden tidsbegrænsning";
const DESCRIPTION = `Gratis tidsregistrering til web, telefon og browser: op til ${FREE_MAX_SEATS} brugere, ${FREE_MAX_ACTIVE_CLIENTS} kunder og ubegrænsede timer. Intet betalingskort og ingen udløbsdato.`;

export const metadata: Metadata = {
  title: { absolute: `${TITLE} | TimeTrack` },
  description: DESCRIPTION,
  alternates: { canonical: "/gratis-tidsregistrering" },
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
    url: "/gratis-tidsregistrering",
    type: "website",
  },
};

const INCLUDED = [
  "Timer med start og stop, og tid skrevet ind bagefter",
  "Ubegrænsede projekter og registreringer",
  `Op til ${FREE_MAX_ACTIVE_CLIENTS} aktive kunder og ${FREE_MAX_SEATS} brugere`,
  "Klippekort, der selv trækker timerne fra saldoen",
  "Faktura ud fra timerne, og integration til Billy og Dinero",
  "Rapporter pr. dag, uge og måned",
  "Web, telefon, browserudvidelse og desktop",
  "Database og backup i EU, og du kan altid hente dine data ud",
];

// Ingen funktion er låst på Gratis (#1012): planerne afgør kun, hvor mange
// kunder og brugere der er plads til. Tabellen må derfor aldrig vise en
// funktion som "nej" på Gratis.
const GRATIS_VS_PAID = [
  {
    what: "Pris",
    free: PLAN_PRICES.gratis.price,
    paid: PLAN_PRICES.selvstaendig.price,
  },
  {
    what: "Aktive kunder",
    free: String(FREE_MAX_ACTIVE_CLIENTS),
    paid: "Ubegrænset",
  },
  { what: "Brugere", free: String(FREE_MAX_SEATS), paid: "1" },
  { what: "Timer og projekter", free: "Ubegrænset", paid: "Ubegrænset" },
  { what: "Klippekort", free: "Ja", paid: "Ja" },
  { what: "Faktura ud fra timerne", free: "Ja", paid: "Ja" },
  { what: "Billy og Dinero (kræver Dinero Pro)", free: "Ja", paid: "Ja" },
];

const FAQ = [
  {
    question: "Er det virkelig gratis?",
    answer: `Ja. Gratis har ingen udløbsdato og kræver intet betalingskort. Du kan bruge den med op til ${FREE_MAX_SEATS} brugere og ${FREE_MAX_ACTIVE_CLIENTS} aktive kunder, så længe du vil.`,
  },
  {
    question: "Hvad sker der med prøveperioden?",
    answer: `Nye konti kan prøve en betalt plan i ${TRIAL_DAYS} dage uden betalingskort. Vælger du ikke en betalt plan bagefter, fortsætter du automatisk på Gratis uden at miste data.`,
  },
  {
    question: "Kan jeg bruge den gratis version til mine ansatte?",
    answer: `Gratis har plads til ${FREE_MAX_SEATS} brugere, så et lille team kan registrere tid på de samme kunder. Skal ansattes arbejdstid, ferie og fravær registreres efter loven, kræver det Virksomhed-planen til ${PLAN_PRICES.virksomhed.price} ekskl. moms, ${PLAN_PRICES.virksomhed.extra}.`,
  },
  {
    question:
      "Hvad er forskellen på gratis tidsregistrering og en der fakturerer?",
    answer: `I et program, der kun tager tid, skal du selv flytte timerne over på fakturaen. I TimeTrack laver du fakturaen ud fra timerne, og tid på et klippekort trækkes fra saldoen. Det er med på Gratis for op til ${FREE_MAX_ACTIVE_CLIENTS} aktive kunder.`,
  },
  {
    question: "Hvornår skal jeg betale?",
    answer: `Når du får flere end ${FREE_MAX_ACTIVE_CLIENTS} aktive kunder eller ${FREE_MAX_SEATS} brugere. Privat har plads til ${PRIVAT_MAX_ACTIVE_CLIENTS} aktive kunder for ${PLAN_PRICES.privat.price}, og Selvstændig har ubegrænset antal kunder for ${PLAN_PRICES.selvstaendig.price}. Priserne er ekskl. moms. En kunde, du arkiverer, tæller ikke med.`,
  },
  {
    question: "Er der reklamer?",
    answer: "Nej. TimeTrack har ingen reklamer, heller ikke på Gratis.",
  },
];

export default function GratisTidsregistreringPage() {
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
      title="Gratis tidsregistrering, der ikke udløber"
      subtitle={`Registrér din tid på web, telefon og i browseren. Gratis for op til ${FREE_MAX_SEATS} brugere med ${FREE_MAX_ACTIVE_CLIENTS} kunder, uden betalingskort og uden udløbsdato.`}
      jsonLd={faqSchema}
      faqItems={FAQ}
      relatedLinks={[
        {
          href: "/timeregistrering-app",
          title: "Tidsregistrering-app",
          description: "Registrér fra telefon, browser og desktop.",
        },
        {
          href: "/online-stopur",
          title: "Online stopur",
          description: "Tag tid uden at oprette en konto.",
        },
        {
          href: "/timeseddel-skabelon",
          title: "Timeseddel-skabelon",
          description: "Hvis du hellere vil bruge papir eller Excel.",
        },
        {
          href: "/hourtick-alternativ",
          title: "Hourtick alternativ",
          description: "Gratis til hele teamet, med fakturering og klippekort.",
        },
        {
          href: "/timer-til-faktura",
          title: "Fra timer til faktura",
          description: "Sådan bliver timerne til en faktura.",
        },
        {
          href: "/pricing",
          title: "Priser",
          description: "Sammenlign alle planer.",
        },
      ]}
      ctaTitle="Opret din gratis konto"
      ctaSubtitle="Det tager under et minut, og du kan starte timeren med det samme."
    >
      <section className={mk.section}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <div>
            <h2 className={mk.h2}>Det får du gratis</h2>
            <p className={`${mk.body} mt-4`}>
              Alle funktioner er med. Grænsen går ved {FREE_MAX_ACTIVE_CLIENTS}{" "}
              aktive kunder og {FREE_MAX_SEATS} brugere.
            </p>
          </div>
          <ul
            className={`${mk.body} grid gap-x-8 gap-y-3 self-start sm:grid-cols-2`}
          >
            {INCLUDED.map((item) => (
              <li key={item} className="border-b border-tt-streg pb-3">
                {item}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <ShotSection
        title="Også klippekort er med på Gratis"
        intro="Sælger du timer på forhånd, kan du se saldoen for hver kunde og få besked, når et kort er ved at være brugt."
        tone="flade"
      >
        <Shot
          shot={SHOTS.klippekort}
          caption="Klippekort i TimeTrack, med opdigtede testkunder."
        />
      </ShotSection>

      <section className={mk.section}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <div>
            <h2 className={mk.h2}>Gratis eller Selvstændig?</h2>
            <p className={`${mk.body} mt-4`}>
              Du kan det samme på begge. Du betaler, når du får flere kunder,
              ikke for at låse en funktion op.
            </p>
          </div>
          <div>
            <table className="w-full text-left text-[17px]">
              <thead>
                <tr className="border-b border-tt-kant">
                  <th scope="col" className="py-3 pr-3 font-semibold">
                    <span className="sr-only">Hvad</span>
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    Gratis
                  </th>
                  <th scope="col" className="py-3 pl-3 font-semibold">
                    Selvstændig
                  </th>
                </tr>
              </thead>
              <tbody className="text-tt-graa">
                {GRATIS_VS_PAID.map((row) => (
                  <tr key={row.what} className="border-b border-tt-streg">
                    <th
                      scope="row"
                      className="py-3 pr-3 font-medium text-tt-blaek"
                    >
                      {row.what}
                    </th>
                    <td className="px-3 py-3 tabular-nums">{row.free}</td>
                    <td className="py-3 pl-3 tabular-nums">{row.paid}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className={`${mk.fine} mt-4`}>
              {VAT_NOTE} Er I flere om de samme kunder, koster Team{" "}
              {PLAN_PRICES.team.price} ({PLAN_PRICES.team.extra}), og skal
              ansattes arbejdstid registreres efter loven, er det Virksomhed til{" "}
              {PLAN_PRICES.virksomhed.price} ({PLAN_PRICES.virksomhed.extra}).{" "}
              <Link href="/pricing" className={mk.link}>
                Sammenlign alle planer
              </Link>
            </p>
          </div>
        </div>
      </section>

      <FeatureRows
        title="Hvornår er noget andet bedre?"
        tone="flade"
        items={[
          {
            title: "Et regneark",
            text: (
              <>
                Har du én kunde og få timer, er et ark nok. Hent en{" "}
                <Link href="/timeregistrering-excel" className={mk.link}>
                  gratis Excel-skabelon
                </Link>
                , og skift, når det bliver besværligt.
              </>
            ),
          },
          {
            title: "Et stort team",
            text: (
              <>
                Skal mange medarbejdere registrere tid gratis, har andre
                programmer plads til flere brugere uden betaling. Se{" "}
                <Link href="/hourtick-alternativ" className={mk.link}>
                  sammenligningen af Hourtick og TimeTrack
                </Link>
                .
              </>
            ),
          },
          {
            title: "Kun telefonen",
            text: (
              <>
                TimeTrack findes til iPhone og Android. Se, hvad{" "}
                <Link href="/timeregistrering-app" className={mk.link}>
                  appen til tidsregistrering
                </Link>{" "}
                kan.
              </>
            ),
          },
        ]}
      />
    </SEOPageLayout>
  );
}
