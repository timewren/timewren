import type { Metadata } from "next";
import Link from "next/link";
import { AppStoreBadge } from "@/components/marketing/AppStoreBadge";
import { CampaignLink } from "@/components/marketing/CampaignLink";
import { FeatureRows } from "@/components/marketing/FeatureRows";
import { mk } from "@/components/marketing/mk";
import { PlanRows, ShotSection } from "@/components/marketing/PlanRows";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import { playStoreUrl } from "@/lib/app-stores";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
  PRIVAT_MAX_ACTIVE_CLIENTS,
} from "@/lib/billing/plan-limits";
import {
  appLinkHref,
  PRIVAT_PRICE_MONTHLY,
  SUBSCRIPTION_PRICE_MONTHLY,
} from "@/lib/config";

const TITLE = "Tidsregistrering app gratis: iPhone og Android";
const DESCRIPTION = `Gratis app til tidsregistrering: op til ${FREE_MAX_SEATS} brugere og ${FREE_MAX_ACTIVE_CLIENTS} kunder koster 0 kr. Start timeren på telefonen, i browseren eller på computeren.`;

export const metadata: Metadata = {
  title: { absolute: `${TITLE} | TimeTrack` },
  description: DESCRIPTION,
  alternates: { canonical: "/timeregistrering-app" },
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
    url: "/timeregistrering-app",
    type: "website",
  },
};

const googlePlay = playStoreUrl("timetrack");

const PLATFORMS = [
  {
    name: "iPhone, iPad og Android",
    status: "Virker i dag",
    text: "Start og stop timeren fra telefonen, skriv tid ind for tidligere dage, og se ugens og månedens timer. Appen kan bruges uden konto, og timerne synkroniseres, når du logger ind.",
    href: "/download",
  },
  {
    name: "Telefonens browser",
    status: "Virker i dag",
    text: "Åbn app.timetrack.dk på telefonen, og læg siden på hjemmeskærmen. Så åbner den som en app, også uden netforbindelse.",
    href: "/features",
  },
  {
    name: "Chrome og Edge",
    status: "Virker i dag",
    text: "Browserudvidelsen starter og stopper timeren med ét klik, uden at du forlader den side, du arbejder på.",
    href: "/browser-extension",
  },
  {
    name: "Mac og Windows",
    status: "Virker i dag",
    text: "Desktop-appen holder timeren tæt på, også når browseren er lukket.",
    href: "/desktop",
  },
];

const FAQ = [
  {
    question: "Findes der en gratis app til tidsregistrering?",
    answer: `Ja. TimeTrack er gratis for op til ${FREE_MAX_SEATS} brugere med ${FREE_MAX_ACTIVE_CLIENTS} kunder, og alle apps er med, også på Gratis. Har du brug for flere kunder, har Privat plads til ${PRIVAT_MAX_ACTIVE_CLIENTS} aktive kunder og koster ${PRIVAT_PRICE_MONTHLY} kr./md., og Selvstændig har ubegrænset antal kunder for ${SUBSCRIPTION_PRICE_MONTHLY} kr./md. Priserne er ekskl. moms.`,
  },
  {
    question: "Findes appen i App Store og Google Play?",
    answer:
      "Ja. Appen til iPhone og iPad ligger i App Store, og Android-appen ligger i Google Play. Du kan også bruge TimeTrack i telefonens browser og lægge den på hjemmeskærmen. Dine timer følger med over i appen.",
  },
  {
    question: "Kan jeg registrere tid uden internet?",
    answer:
      "Ja. Webappen kan åbnes uden netforbindelse, og appen gemmer timerne på telefonen, indtil der er forbindelse igen.",
  },
  {
    question: "Synkroniserer appen med computeren?",
    answer:
      "Ja. Web, telefon, browserudvidelse og desktop bruger den samme konto, så en timer startet på telefonen kan stoppes på computeren.",
  },
  {
    question:
      "Kan appen bruges til den lovpligtige registrering af arbejdstid?",
    answer:
      "Ja, med Virksomhed-planen. Medarbejderne kan checke ind og ud, og registreringerne gemmes med historik, som loven kræver.",
  },
];

export default function TimeregistreringAppPage() {
  const schema = [
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: FAQ.map((f) => ({
        "@type": "Question",
        name: f.question,
        acceptedAnswer: { "@type": "Answer", text: f.answer },
      })),
    },
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "TimeTrack",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web, Windows, macOS, iOS, Android",
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "DKK",
      },
    },
  ];

  return (
    <SEOPageLayout
      title="Gratis app til tidsregistrering"
      subtitle={`Gratis for op til ${FREE_MAX_SEATS} brugere og ${FREE_MAX_ACTIVE_CLIENTS} kunder. Start timeren på telefonen, i browseren eller på computeren, og se timerne samme sted.`}
      showHeroCta={false}
      heroExtra={
        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
          <AppStoreBadge brand="timetrack" height={48} eager />
          {googlePlay ? (
            <a
              href={googlePlay}
              className="inline-flex min-h-12 items-center rounded-lg border border-brand-200 bg-white px-5 py-2.5 font-medium text-brand-700 transition-colors hover:bg-brand-50"
            >
              Hent i Google Play
            </a>
          ) : null}
          <CampaignLink
            data-signup-location="hero"
            href={appLinkHref("/register")}
            data-cta=""
            className="font-medium text-brand-700 underline underline-offset-4"
          >
            Eller opret en konto i browseren
          </CampaignLink>
        </div>
      }
      jsonLd={schema}
      faqItems={FAQ}
      relatedLinks={[
        {
          href: "/tidsregistrering",
          title: "Tidsregistrering",
          description: "Systemet til medarbejdere og selvstændige.",
        },
        {
          href: "/online-stopur",
          title: "Online stopur",
          description: "Tag tid direkte i browseren.",
        },
        {
          href: "/privat",
          title: "Til privatpersoner",
          description: "Se hvor din tid faktisk går hen.",
        },
        {
          href: "/selvstaendig",
          title: "Til selvstændige",
          description: "Klippekort og faktura ud fra timerne.",
        },
      ]}
      ctaTitle="Start timeren i dag"
      ctaSubtitle="Opret en gratis konto på under et minut. Du behøver ikke et betalingskort."
    >
      <ShotSection
        title="Sådan ser appen ud"
        intro="Tryk på et projekt for at starte timeren, eller skriv tiden ind bagefter. Timerne ligger på computeren med det samme."
      >
        <div className="grid items-start gap-8 lg:grid-cols-[320px_1fr] [&>*]:min-w-0">
          <Shot
            shot={SHOTS.mobil}
            caption="Forsiden på telefonen, med opdigtede testkunder."
            framed
            maxWidth={260}
          />
          <Shot
            shot={SHOTS.tid}
            caption="De samme timer på computeren. Tid på et klippekort er trukket fra saldoen."
          />
        </div>
      </ShotSection>

      <FeatureRows
        title="Fra timeren på telefonen til fakturaen"
        intro="Mange gratis apps stopper ved timerne. Er du selvstændig, er det først halvdelen af arbejdet."
        tone="flade"
        items={[
          {
            title: "Glemt at starte timeren?",
            text: "Skriv det, som du ville sige det: “2 timer på hjemmeside til Jensen i går”. TimeTrack finder kunden, projektet og datoen, og du godkender.",
          },
          {
            title: "Kunder med klippekort",
            text: (
              <>
                Har kunden betalt for 10 eller 20 timer på forhånd, trækkes
                tiden fra{" "}
                <Link href="/klippekort" className={mk.link}>
                  klippekortet
                </Link>
                , når du gemmer. Du får besked, før det er brugt op.
              </>
            ),
          },
          {
            title: "Faktura ud fra timerne",
            text: (
              <>
                Vælg kunde og periode, så bliver de timer, du ikke har
                faktureret endnu, til{" "}
                <Link href="/timeregistrering-til-faktura" className={mk.link}>
                  linjer på fakturaen
                </Link>
                . Bruger du Billy eller Dinero, kan den sendes dertil.
              </>
            ),
          },
          {
            title: "Uden netforbindelse",
            text: "Appen gemmer timerne på telefonen, indtil der er forbindelse igen. Så mangler timen i kælderen eller toget ikke bagefter.",
          },
        ]}
      />

      <section className="px-4 py-16 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-balance text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Én konto, fire måder at registrere på
          </h2>
          <div className="mt-8 grid gap-px overflow-hidden rounded-2xl border border-gray-200 bg-gray-200 sm:grid-cols-2">
            {PLATFORMS.map((p) => (
              <div key={p.name} className="bg-white p-6">
                <p className="font-semibold text-gray-900">{p.name}</p>
                <p
                  className={`mt-1 text-sm font-medium ${p.status === "Virker i dag" ? "text-green-700" : "text-amber-700"}`}
                >
                  {p.status}
                </p>
                <p className="mt-3 leading-relaxed text-gray-600">{p.text}</p>
                {p.href ? (
                  <Link
                    href={p.href}
                    className="mt-3 inline-block text-sm font-semibold text-brand-700 hover:text-brand-800"
                  >
                    {p.href === "/download" ? "Hent appen" : "Læs mere"}
                  </Link>
                ) : null}
              </div>
            ))}
          </div>

          <div className="mt-16 flex flex-col gap-4 rounded-2xl border border-brand-100 bg-brand-50 p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
            <div>
              <h2 className="text-balance text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
                Hent appen til telefonen
              </h2>
              <p className="mt-2 text-lg leading-relaxed text-gray-700">
                Appen kan bruges uden konto. Til computeren finder du
                desktop-appen på{" "}
                <Link
                  href="/download"
                  className="font-medium text-brand-700 underline underline-offset-2"
                >
                  download-siden
                </Link>
                .
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-3">
              <AppStoreBadge brand="timetrack" height={54} />
              {googlePlay ? (
                <a
                  href={googlePlay}
                  className="inline-flex min-h-11 items-center rounded-lg border border-brand-200 bg-white px-5 py-2.5 font-medium text-brand-700 transition-colors hover:bg-brand-50"
                >
                  Hent i Google Play
                </a>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      <PlanRows plans={["gratis", "privat", "selvstaendig"]} tone="flade" />
    </SEOPageLayout>
  );
}
