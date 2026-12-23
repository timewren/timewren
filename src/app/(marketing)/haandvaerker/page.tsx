import {
  Camera,
  Car,
  ClipboardSignature,
  FileText,
  Package,
  Smartphone,
} from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { AppStoreBadge } from "@/components/marketing/AppStoreBadge";
import { CTASection } from "@/components/marketing/CTASection";
import { FAQAccordion } from "@/components/marketing/FAQAccordion";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { mk } from "@/components/marketing/mk";
import { Navigation } from "@/components/Navigation";
import { playStoreUrl } from "@/lib/app-stores";
import { appLinkHref } from "@/lib/config";
import {
  AFTER_TRIAL_SOLO,
  PLAN_PRICES,
  TRIAL_DAYS,
  VAT_NOTE,
} from "@/lib/marketing/pricing-copy";

// Søgeord med dansk volumen i repoets egne data (docs/research/2026-10-11-
// dansk-vaekst.md og docs/marketing/research-2026-09-29.md): "timeregistrering
// håndværker" og "tidsregistrering håndværker". Se rapporten i PR'en.
const TITLE = "Timeregistrering for håndværkere: timer pr. sag";
const DESCRIPTION =
  "Timer, materialer og kørsel på sagen fra telefonen. Kunden godkender timesedlen med en underskrift, og fakturaen er klar på få minutter.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "timeregistrering håndværker",
    "tidsregistrering håndværker",
    "timeseddel håndværker",
    "sagsstyring håndværker",
    "timesedler app",
  ],
  alternates: { canonical: "/haandvaerker" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/haandvaerker",
    type: "website",
  },
};

/** Signup med branche (sætter "sag" og sagsfelterne) og kilde til målingen. */
const SIGNUP_HREF = appLinkHref(
  "/register?branche=haandvaerk&kilde=haandvaerker",
);

const FEATURES = [
  {
    icon: Smartphone,
    title: "Timer pr. sag fra telefonen",
    text: "Start timeren, når du går i gang, eller skriv timerne ind om aftenen. Hver sag har kunde, adresse og et link til kortet.",
  },
  {
    icon: Package,
    title: "Materialer på sagen",
    text: "Skriv materialet ind på én linje, når du har købt det: antal, enhed og kostpris. Avancen lægges på, og kvitteringen tages som billede.",
  },
  {
    icon: Car,
    title: "Kørsel med km",
    text: "Km pr. tur på sagen med statens takst eller jeres egen sats. Kørslen kan faktureres, og oversigten pr. medarbejder kan hentes som CSV til den skattefri godtgørelse.",
  },
  {
    icon: Camera,
    title: "Billeder før og efter",
    text: "Tag billeder direkte fra sagen. De ligger samlet på sagen, så du har dokumentationen, hvis der kommer spørgsmål.",
  },
  {
    icon: ClipboardSignature,
    title: "Kunden kvitterer for timesedlen",
    text: "Vis ugens timer, materialer og kørsel på telefonen, og lad kunden skrive under med fingeren. Eller send et link, kunden kan godkende hjemmefra.",
  },
  {
    icon: FileText,
    title: "Faktura på få minutter",
    text: "Tid og materialer samles i én fakturakladde. Fast pris og a conto virker også. Kladden kan sendes videre til Billy, Dinero eller e-conomic.",
  },
] as const;

const FAQ = [
  {
    question: "Er TimeTrack et ordrestyringssystem?",
    answer:
      "Nej. TimeTrack er timer, materialer, kørsel og faktura på sagen. Der er ingen varekataloger fra grossister, ingen tilbudsmodul og ingen KLS. Har du brug for det, er et ordrestyringssystem som Ordrestyring, Minuba eller Apacta et bedre valg. TimeTrack passer til den lille virksomhed, der vil have timerne og materialerne fra pladsen til fakturaen uden papir.",
  },
  {
    question: "Kan svenden registrere fra telefonen?",
    answer:
      "Ja. Timer registreres i appen til iPhone og Android og i mobilens browser. Materialer, kørsel, billeder og kundens underskrift virker i dag i mobilens browser, som kan lægges på hjemmeskærmen. De kommer også i appen.",
  },
  {
    question: "Hvordan godkender kunden timesedlen?",
    answer:
      "Du laver en timeseddel for perioden på sagen. Kunden ser timer, materialer og kørsel og skriver under med fingeren på din telefon, eller du sender et link. Godkendelsen gemmes med navn og tidspunkt og står på fakturaen.",
  },
  {
    question: "Hvad koster kørsel pr. km?",
    answer:
      "Kørslen regnes med statens takst for skattefri kørselsgodtgørelse for det år, turen er kørt, medmindre du sætter jeres egen sats under Indstillinger. Satsen gemmes på hver tur, så en ny sats ikke ændrer gamle ture.",
  },
  {
    question: "Kan jeg fakturere fast pris?",
    answer:
      "Ja. En sag kan have en fast pris, og du kan fakturere hele beløbet eller a conto undervejs. Timerne registreres stadig på sagen, så du kan se, om tilbuddet holdt.",
  },
  {
    question: "Skal mine ansattes arbejdstid registreres?",
    answer:
      "Ja. Siden 1. juli 2024 skal arbejdsgivere i Danmark registrere de ansattes daglige arbejdstid. Planen Virksomhed har check ind og ud, ferie, fravær og overtid.",
  },
];

const PLANS = [
  PLAN_PRICES.gratis,
  PLAN_PRICES.selvstaendig,
  PLAN_PRICES.team,
  PLAN_PRICES.virksomhed,
];

const SHOTS = [
  {
    src: "/screenshots/marketing/haandvaerker-sag.webp",
    alt: "En sag på telefonen med arbejdsadresse, materialer og kørsel",
    caption: "Sagen på telefonen: adresse, materialer og kørsel.",
  },
  {
    src: "/screenshots/marketing/haandvaerker-kvittering.webp",
    alt: "Timesedlen, som kunden skriver under på med fingeren",
    caption: "Kunden kvitterer for ugens timer med fingeren.",
  },
] as const;

export default function HaandvaerkerPage() {
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
  const android = playStoreUrl("timetrack");

  return (
    <div className={mk.page}>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <Navigation />

      <MarketingHero
        badge="Til håndværkere"
        title="Timer, materialer og kørsel på sagen. Fra telefonen."
        subtitle="Til tømrere, elektrikere, VVS'ere, malere og murere med op til ti ansatte. Kunden kvitterer for timesedlen, og fakturaen er klar uden at taste noget to gange."
      >
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href={SIGNUP_HREF}
            data-cta=""
            data-signup-location="haandvaerker-hero"
            className={mk.btnPrimary}
          >
            Prøv gratis i {TRIAL_DAYS} dage
          </Link>
          <Link href="#priser" className={mk.btnSecondary}>
            Se priser
          </Link>
        </div>
        <p className={`${mk.fine} mt-4 max-w-xl`}>{AFTER_TRIAL_SOLO}</p>
      </MarketingHero>

      <section aria-labelledby="funktioner" className={mk.section}>
        <div className={mk.wrap}>
          <h2 id="funktioner" className={mk.h2}>
            Det får du som håndværker
          </h2>
          <ul className="mt-12 grid gap-x-10 gap-y-10 md:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <li key={f.title}>
                <f.icon className="h-6 w-6 text-tt-gran" aria-hidden="true" />
                <h3 className={`${mk.h3} mt-3`}>{f.title}</h3>
                <p className={`${mk.body} mt-2`}>{f.text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section
        aria-labelledby="skaermbilleder"
        className={`${mk.section} bg-tt-flade`}
      >
        <div className={mk.wrap}>
          <h2 id="skaermbilleder" className={mk.h2}>
            Sådan ser det ud på pladsen
          </h2>
          <div className="mt-12 grid gap-8 sm:grid-cols-2 lg:max-w-4xl">
            {SHOTS.map((shot) => (
              <figure key={shot.src}>
                <div className={mk.shot}>
                  <Image
                    src={shot.src}
                    alt={shot.alt}
                    width={780}
                    height={1688}
                    className="h-auto w-full"
                    sizes="(min-width: 640px) 40vw, 100vw"
                  />
                </div>
                <figcaption className={`${mk.fine} mt-3`}>
                  {shot.caption}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      <section aria-labelledby="arbejdsgang" className={mk.section}>
        <div className={`${mk.wrap} max-w-3xl`}>
          <h2 id="arbejdsgang" className={mk.h2}>
            En uge med et badeværelse
          </h2>
          <ol className={`${mk.body} mt-8 list-decimal space-y-4 pl-6`}>
            <li>
              <strong className="text-tt-blaek">Mandag:</strong> sagen oprettes
              med kunden og adressen. Svenden tager et før-billede og starter
              timeren.
            </li>
            <li>
              <strong className="text-tt-blaek">Tirsdag:</strong> gipsplader og
              skruer hentes hos grossisten. Materialet skrives ind på sagen med
              kvitteringen, og turen til grossisten med km.
            </li>
            <li>
              <strong className="text-tt-blaek">Fredag:</strong> kunden ser
              ugens timer og materialer på telefonen og skriver under.
            </li>
            <li>
              <strong className="text-tt-blaek">Mandag efter:</strong> mester
              trykker &quot;Lav fakturakladde&quot;. Tid, materialer og kørsel
              står som linjer, og kundens godkendelse står på fakturaen. Kladden
              sendes til{" "}
              <Link href="/billy" className={mk.link}>
                Billy
              </Link>
              ,{" "}
              <Link href="/dinero" className={mk.link}>
                Dinero
              </Link>{" "}
              eller{" "}
              <Link href="/e-conomic" className={mk.link}>
                e-conomic
              </Link>
              .
            </li>
          </ol>
        </div>
      </section>

      <section aria-labelledby="apps" className={`${mk.section} bg-tt-flade`}>
        <div className={`${mk.wrap} max-w-3xl`}>
          <h2 id="apps" className={mk.h2}>
            Apps til iPhone og Android
          </h2>
          <p className={`${mk.body} mt-5`}>
            Timer registreres i appen og i mobilens browser. Materialer, kørsel,
            billeder og kundens underskrift virker i dag i mobilens browser, som
            du kan lægge på hjemmeskærmen.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <AppStoreBadge brand="timetrack" />
            {android && (
              <Link href={android} className={mk.link}>
                Hent appen i Google Play
              </Link>
            )}
          </div>
        </div>
      </section>

      <section
        id="priser"
        aria-labelledby="priser-heading"
        className={mk.section}
      >
        <div className={mk.wrap}>
          <h2 id="priser-heading" className={mk.h2}>
            Pris
          </h2>
          <p className={`${mk.body} mt-4 max-w-2xl`}>
            Materialer, kørsel, billeder og timeseddel er med i alle planer.
            {` ${VAT_NOTE}`}
          </p>
          <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PLANS.map((plan) => (
              <li key={plan.key} className={`${mk.card} p-6`}>
                <h3 className={mk.h3}>{plan.name}</h3>
                <p className="mt-3 text-2xl font-bold tracking-[-0.02em]">
                  {plan.price}
                </p>
                {plan.extra && <p className={mk.fine}>{plan.extra}</p>}
                <p className={`${mk.fine} mt-3`}>{plan.includes}</p>
              </li>
            ))}
          </ul>
          <p className={`${mk.fine} mt-6`}>
            <Link href="/pricing" className={mk.link}>
              Se alle planer og hvad de indeholder
            </Link>
          </p>
        </div>
      </section>

      <section className={`${mk.section} bg-tt-flade`}>
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <h2 className={mk.h2}>Spørgsmål og svar</h2>
          <FAQAccordion
            items={FAQ.map((f) => ({
              question: f.question,
              answer: <p>{f.answer}</p>,
            }))}
          />
        </div>
      </section>

      <CTASection
        title="Få timesedlerne ud af bilen"
        subtitle="Opret en sag, skriv dagens timer og materialer ind, og lav fakturakladden bagefter."
        primaryHref={SIGNUP_HREF}
      />

      <Footer />
    </div>
  );
}
