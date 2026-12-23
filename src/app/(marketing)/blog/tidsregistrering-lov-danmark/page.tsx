import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { BlogBreadcrumbs } from "@/components/marketing/Breadcrumbs";
import { CampaignLink } from "@/components/marketing/CampaignLink";
import { Navigation } from "@/components/Navigation";
import { appLinkHref, getMarketingUrl } from "@/lib/config";

const TITLE = "Gælder tidsregistreringsloven for freelancere?";
const DESCRIPTION =
  "Freelancer uden ansatte? Så er du ikke omfattet af kravet om tidsregistrering. Se hvornår det ændrer sig, og hvorfor det stadig kan betale sig.";
const LOV = "https://www.retsinformation.dk/eli/lta/2024/982";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    images: ["/opengraph-image"],
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: { canonical: "/blog/tidsregistrering-lov-danmark" },
};

export default function TidsregistreringLovDanmarkPage() {
  const schema = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: TITLE,
    description: DESCRIPTION,
    author: {
      "@type": "Person",
      name: "Mads Holst Jensen",
    },
    publisher: {
      "@type": "Organization",
      name: "TimeTrack",
      url: "https://timetrack.dk",
    },
    datePublished: "2026-03-28",
    dateModified: "2026-12-22",
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": new URL("/blog/tidsregistrering-lov-danmark", getMarketingUrl())
        .href,
    },
  };

  return (
    <div className="min-h-screen bg-white">
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <Navigation />

      <article className="mx-auto max-w-2xl px-4 py-16 sm:px-6 sm:py-24">
        <header>
          <BlogBreadcrumbs slug="tidsregistrering-lov-danmark" />
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            Gælder tidsregistreringsloven for freelancere?
          </h1>
          <p className="mt-4 text-lg text-slate-600">
            Nej, ikke hvis du er selvstændig uden ansatte. Her er, hvornår det
            ændrer sig, og hvorfor det stadig kan betale sig at registrere tid.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
            <span>Af Mads Holst Jensen</span>
            <span>28. marts 2026</span>
            <span>Opdateret 22. december 2026</span>
            <span>2 min læsetid</span>
          </div>
        </header>

        <div className="prose-article mt-12 space-y-8 text-slate-700 leading-relaxed">
          <h2 className="text-2xl font-bold text-slate-900">Kort svar</h2>
          <p>
            Kravet om at registrere daglig arbejdstid gælder for lønmodtagere,
            altså personer, der får løn for personligt arbejde i et
            ansættelsesforhold (
            <a href={LOV} className="text-brand-600 underline">
              lovbekendtgørelse nr. 982 af 12. august 2024, § 2 og § 4 b
            </a>
            ). Arbejder du som selvstændig uden ansatte, er der ingen, du skal
            registrere for.
          </p>

          <h2 className="text-2xl font-bold text-slate-900">
            Hvornår ændrer det sig?
          </h2>
          <ul className="list-disc space-y-2 pl-6">
            <li>
              <strong>Du ansætter nogen.</strong> Så skal deres arbejdstid
              registreres, også hvis det er én person på deltid.
            </li>
            <li>
              <strong>Din kunde stiller krav.</strong> En kunde kan bede dig
              registrere tid i sit system. Det er en del af jeres aftale og ikke
              et krav efter loven.
            </li>
          </ul>
          <p>
            Reglerne for arbejdsgivere, herunder undtagelser og opbevaring, står
            i guiden til{" "}
            <Link
              href="/tidsregistrering-lovkrav"
              className="text-brand-600 underline"
            >
              lovkrav om tidsregistrering af medarbejdere
            </Link>
            .
          </p>

          <h2 className="text-2xl font-bold text-slate-900">
            Hvorfor registrere alligevel?
          </h2>
          <ul className="list-disc space-y-2 pl-6">
            <li>Fakturaen bygger på timer, du kan dokumentere.</li>
            <li>Et klippekort kræver, at forbruget kan følges.</li>
            <li>Du kan se, hvilke opgaver og kunder der tager din tid.</li>
          </ul>
          <p>
            Med{" "}
            <Link href="/tidsregistrering" className="text-brand-600 underline">
              tidsregistrering i TimeTrack
            </Link>{" "}
            registrerer du tid pr. kunde og projekt og henter timerne ud som
            rapport eller CSV.
          </p>
        </div>

        {/* CTA */}
        <div className="mt-16 rounded-2xl bg-slate-50 p-8 text-center">
          <h2 className="text-2xl font-bold text-slate-900">
            F&aring; styr p&aring; tidsregistreringen
          </h2>
          <p className="mt-2 text-slate-600">
            TimeTrack gør det nemt at registrere tid, også når du arbejder for
            dig selv.
          </p>
          <CampaignLink
            data-signup-location="article"
            href={appLinkHref("/register")}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-8 py-4 font-semibold text-white hover:bg-brand-700"
          >
            Start gratis pr&oslash;veperiode
            <ArrowRight className="h-5 w-5" />
          </CampaignLink>
          <p className="mt-2 text-sm text-slate-500">
            Prøv gratis i 30 dage. Intet betalingskort.
          </p>
        </div>

        {/* Related */}
        <div className="mt-12 border-t border-slate-200 pt-8">
          <h3 className="font-semibold text-slate-900">Relaterede artikler</h3>
          <ul className="mt-4 space-y-2">
            <li>
              <Link
                href="/blog/timeregistrering-freelancer-guide"
                className="text-brand-600 hover:text-brand-700"
              >
                Timeregistrering som freelancer: Den komplette guide →
              </Link>
            </li>
            <li>
              <Link
                href="/blog/vaelg-tidsregistrering"
                className="text-brand-600 hover:text-brand-700"
              >
                S&aring;dan v&aelig;lger du det rigtige tidsregistreringssystem
                →
              </Link>
            </li>
          </ul>
        </div>
      </article>

      <Footer />
    </div>
  );
}
