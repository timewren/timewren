import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { BlogBreadcrumbs } from "@/components/marketing/Breadcrumbs";
import { CTASection } from "@/components/marketing/CTASection";
import { mk } from "@/components/marketing/mk";
import { SHOTS, Shot } from "@/components/marketing/Shot";
import { Navigation } from "@/components/Navigation";
import { getMarketingUrl } from "@/lib/config";
import {
  FREE_LIMITS,
  PLAN_PRICES,
  VAT_NOTE,
} from "@/lib/marketing/pricing-copy";

const TITLE = "Dinero + TimeTrack: Automatisk fakturering for freelancere";
const DESCRIPTION =
  "Forbind Dinero med TimeTrack trin for trin: hent dine kunder, vælg konto, send fakturaen som kladde eller bogført, og se, hvornår den er betalt.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: { canonical: "/blog/dinero-timeregistrering-guide" },
};

export default function DineroTimeregistreringGuidePage() {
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
    datePublished: "2026-04-05",
    dateModified: "2026-12-22",
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": new URL("/blog/dinero-timeregistrering-guide", getMarketingUrl())
        .href,
    },
  };

  return (
    <div className={mk.page}>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <Navigation />

      <article className="mx-auto max-w-2xl px-4 py-16 sm:px-6 sm:py-24">
        <header>
          <BlogBreadcrumbs slug="dinero-timeregistrering-guide" />
          <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">
            {TITLE}
          </h1>
          <p className="mt-4 text-lg text-tt-graa">
            Slip for at skrive de samme timer to gange. Her er, hvordan du
            forbinder de to programmer, og hvad der sker med fakturaen bagefter.
          </p>
          <p className="mt-4 text-sm text-tt-graa">
            Af Mads Holst Jensen. Opdateret 22. december 2026.
          </p>
        </header>

        <div className={`${mk.body} mt-10 space-y-6`}>
          <p>
            Kort fortalt: TimeTrack holder styr på timerne, og Dinero holder
            styr på regnskabet. Når måneden er slut, laver du fakturaen ud fra
            timerne i TimeTrack og sender den til Dinero. Vil du kun have
            overblikket og prisen, så se siden om{" "}
            <Link href="/dinero" className={mk.link}>
              timeregistrering til Dinero
            </Link>
            .
          </p>

          <h2 className="pt-6 text-2xl font-bold text-tt-blaek">
            Forbind Dinero med TimeTrack
          </h2>
          <ol className="list-decimal space-y-3 pl-6">
            <li>
              Tjek, at du har Dinero Pro. Har din virksomhed et andet abonnement
              hos Dinero, bliver forbindelsen afvist.
            </li>
            <li>
              Åbn Indstillinger og derefter Integrationer i TimeTrack, og vælg
              Dinero.
            </li>
            <li>
              Log ind hos Dinero, og giv TimeTrack adgang. Du logger ind på
              Dineros egen side, så TimeTrack får aldrig din adgangskode.
            </li>
            <li>
              Hent dine kontakter ind som kunder. Så er navn, adresse og CVR på
              plads, når du skal fakturere.
            </li>
            <li>
              Vælg den konto i Dinero, som dine timer skal bogføres på. Er du i
              tvivl, så spørg din revisor eller bogholder.
            </li>
          </ol>

          <h2 className="pt-6 text-2xl font-bold text-tt-blaek">
            Fra timer til faktura
          </h2>
          <p>
            Registrér tiden, som du plejer: med timeren, fra telefonen eller
            bagefter. Når du vil fakturere, går du til Fakturaer og trykker Fra
            tidsregistreringer. Vælg kunden og perioden, så står de timer, du
            ikke har faktureret endnu, som linjer. Ret teksten, hvis kunden skal
            have det forklaret bedre.
          </p>
          <Shot
            shot={SHOTS.fakturaer}
            caption="Fakturaer i TimeTrack, med opdigtede testkunder."
          />
          <p>
            Tryk derefter Send til Dinero, og vælg, hvor langt fakturaen skal:
          </p>
          <ul className="list-disc space-y-3 pl-6">
            <li>
              <strong className="text-tt-blaek">Kladde.</strong> Fakturaen
              ligger i Dinero, til du selv bogfører den. Det er standard og det
              sikreste valg de første gange.
            </li>
            <li>
              <strong className="text-tt-blaek">Bogført.</strong> Fakturaen får
              nummer i Dinero, men bliver ikke sendt til kunden.
            </li>
            <li>
              <strong className="text-tt-blaek">Bogført og sendt.</strong>{" "}
              Dinero sender fakturaen til kunden på mail.
            </li>
          </ul>
          <p>
            Timerne på fakturaen bliver mærket som fakturerede, så de ikke
            kommer med igen næste måned.
          </p>

          <h2 className="pt-6 text-2xl font-bold text-tt-blaek">
            Når kunden har betalt
          </h2>
          <p>
            Slå automatisk synkronisering til, så henter TimeTrack
            betalingsstatus fra Dinero og markerer fakturaen som betalt. Retter
            du beløb eller linjer i en kladde inde i Dinero, kommer rettelserne
            derimod ikke tilbage til TimeTrack. Ret derfor helst fakturaen, før
            du sender den.
          </p>

          <h2 className="pt-6 text-2xl font-bold text-tt-blaek">
            Klippekort og Dinero
          </h2>
          <p>
            Sælger du timer på forhånd, er rækkefølgen omvendt. Kunden får
            fakturaen, når{" "}
            <Link href="/klippekort" className={mk.link}>
              klippekortet
            </Link>{" "}
            bliver købt, og bagefter trækkes timerne fra saldoen. Der skal ikke
            laves faktura for hver opgave, før kunden køber et nyt kort. Mangler
            du en aftale, kan du hente{" "}
            <Link href="/blog/klippekort-skabelon" className={mk.link}>
              klippekort-skabelonen
            </Link>
            .
          </p>

          <h2 className="pt-6 text-2xl font-bold text-tt-blaek">
            Moms og andre ting, du skal vide
          </h2>
          <ul className="list-disc space-y-3 pl-6">
            <li>
              Fakturaer med 0 % moms sender du direkte fra TimeTrack og ikke
              gennem Dinero.
            </li>
            <li>
              Integrationen er med på alle planer i TimeTrack, men kræver Dinero
              Pro. {FREE_LIMITS} Selvstændig koster{" "}
              {PLAN_PRICES.selvstaendig.price} og har ubegrænset antal kunder.{" "}
              {VAT_NOTE}
            </li>
            <li>
              Bruger du{" "}
              <Link href="/billy" className={mk.link}>
                Billy
              </Link>
              , er arbejdsgangen den samme. Til{" "}
              <Link href="/e-conomic" className={mk.link}>
                e-conomic
              </Link>{" "}
              kan du hente kunder ind og eksportere fakturagrundlaget.
            </li>
          </ul>
        </div>
      </article>

      <CTASection
        title="Prøv det med din næste faktura"
        subtitle="Forbind Dinero, registrér en uges timer, og send fakturaen over som kladde."
      />
      <Footer />
    </div>
  );
}
