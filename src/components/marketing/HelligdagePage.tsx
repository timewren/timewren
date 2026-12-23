import type { Metadata } from "next";
import Link from "next/link";
import { HelligdageTable } from "@/components/marketing/HelligdageTable";
import { HolidayCalendar } from "@/components/marketing/HolidayCalendar";
import { HolidayLawSource } from "@/components/marketing/HolidayLawSource";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { WorkdaysTable } from "@/components/marketing/WorkdaysTable";
import {
  HELLIGDAGE_YEARS,
  helligdageMeta,
  holidayPath,
  yearPath,
} from "@/lib/marketing/arbejdsdage-seo";
import {
  officialHolidays,
  weekdayOf,
  yearSummary,
} from "@/lib/marketing/workdays";

export function helligdageMetadata(year: number): Metadata {
  const { title, description, path } = helligdageMeta(year);
  return {
    title: { absolute: `${title} | TimeTrack` },
    description,
    alternates: { canonical: path },
    robots: { index: true, follow: true },
    openGraph: {
      images: ["/opengraph-image"],
      title,
      description,
      url: path,
      type: "website",
    },
  };
}

/** Fælles side for /helligdage-<år>. */
export function HelligdagePage({ year }: { year: number }) {
  const holidays = officialHolidays(year);
  const s = yearSummary(year);
  const weekend = holidays.filter((h) => {
    const day = weekdayOf(h.date);
    return day === 0 || day === 6;
  });

  const faq = [
    {
      question: `Hvor mange helligdage er der i ${year}?`,
      answer: `Der er ${holidays.length} officielle helligdage i ${year}. ${s.weekdayHolidays} af dem falder på en hverdag, og ${weekend.length} falder i weekenden.`,
    },
    {
      question: "Er store bededag stadig en helligdag?",
      answer:
        "Nej. Store bededag blev afskaffet som helligdag fra 2024, så den er en almindelig arbejdsdag.",
    },
    {
      question: "Er grundlovsdag og juleaftensdag helligdage?",
      answer:
        "Nej. Grundlovsdag, juleaftensdag og nytårsaftensdag er ikke officielle helligdage, men mange har fri eller halv fri efter overenskomst eller aftale.",
    },
  ];

  return (
    <SEOPageLayout
      title={`Helligdage ${year}`}
      showHeroCta={false}
      subtitle={`Alle danske helligdage i ${year} med dato og ugedag. ${s.weekdayHolidays} af dem falder på en hverdag.`}
      jsonLd={{
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faq.map((f) => ({
          "@type": "Question",
          name: f.question,
          acceptedAnswer: { "@type": "Answer", text: f.answer },
        })),
      }}
      faqItems={faq}
      relatedLinks={[
        {
          href: yearPath(year),
          title: `Arbejdsdage ${year}`,
          description: `Arbejdsdage og timer måned for måned i ${year}.`,
        },
        ...HELLIGDAGE_YEARS.filter((y) => y !== year).map((y) => ({
          href: holidayPath(y),
          title: `Helligdage ${y}`,
          description: `Datoer og ugedage i ${y}.`,
        })),
        {
          href: "/arbejdsdage",
          title: "Arbejdsdage pr. år og måned",
          description: "Oversigt over alle år og måneder.",
        },
      ]}
      ctaTitle="Registrér de dage, du faktisk arbejder"
      ctaSubtitle="TimeTrack holder styr på timer, ferie og fravær. Gratis at starte."
    >
      <section className="px-4 pb-16 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Officielle helligdage i {year}
          </h2>
          <div className="mt-6">
            <HelligdageTable year={year} />
          </div>
          <p className="mt-4 text-gray-700">
            Store bededag er ikke med, fordi den blev afskaffet som helligdag
            fra 2024. <HolidayLawSource />
          </p>

          <HolidayCalendar year={year} />

          <h2 className="mt-14 text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Dage, mange har fri
          </h2>
          <p className="mt-3 text-gray-600">
            De er ikke helligdage. Tjek din overenskomst eller kontrakt.
          </p>
          <div className="mt-6">
            <HelligdageTable year={year} optional />
          </div>

          <h2 className="mt-14 text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Arbejdsdage pr. måned i {year}
          </h2>
          <p className="mt-3 text-gray-600">
            Hverdage fra mandag til fredag, når helligdagene er trukket fra.
          </p>
          <div className="mt-6">
            <WorkdaysTable year={year} />
          </div>
          <p className="mt-3 text-sm text-gray-600">
            * Grundlovsdag, juleaftensdag og nytårsaftensdag, når de falder på
            en hverdag. De tæller med som arbejdsdage.
          </p>

          <p className="mt-10 leading-relaxed text-gray-700">
            Vil du se, hvad helligdagene betyder for din arbejdstid, så se{" "}
            <Link
              href={yearPath(year)}
              className="font-medium text-brand-700 underline"
            >
              arbejdsdage {year}
            </Link>
            : {s.workdays} arbejdsdage, når helligdagene på hverdage er trukket
            fra. Skal timerne skrives ned undervejs, kan du hente en{" "}
            <Link
              href="/timeseddel-skabelon"
              className="font-medium text-brand-700 underline"
            >
              gratis timeseddel
            </Link>
            .
          </p>
        </div>
      </section>
    </SEOPageLayout>
  );
}
