import type { Metadata } from "next";
import Link from "next/link";
import { HolidayCalendar } from "@/components/marketing/HolidayCalendar";
import { HolidayLawSource } from "@/components/marketing/HolidayLawSource";
import { MonthTimesheet } from "@/components/marketing/MonthTimesheet";
import { SEOPageLayout } from "@/components/marketing/SEOPageLayout";
import { WorkdaysTable } from "@/components/marketing/WorkdaysTable";
import {
  ARBEJDSDAGE_YEARS,
  arbejdsdageYearMeta,
  HELLIGDAGE_YEARS,
  holidayPath,
  hoursPath,
  monthPath,
  yearPath,
} from "@/lib/marketing/arbejdsdage-seo";
import { CALCULATOR_LINKS } from "@/lib/marketing/calculator-links";
import {
  commonDaysOff,
  formatHours,
  MONTH_NAMES,
  officialHolidays,
  VACATION_DAYS,
  WEEKDAY_NAMES,
  weekdayOf,
  yearSummary,
} from "@/lib/marketing/workdays";

function formatDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("da-DK", {
    day: "numeric",
    month: "long",
  });
}

function isWeekend(date: string): boolean {
  const day = weekdayOf(date);
  return day === 0 || day === 6;
}

export function arbejdsdageMetadata(year: number): Metadata {
  const { title, description, path } = arbejdsdageYearMeta(year);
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

/** Fælles side for /arbejdsdage-<år>. */
export function ArbejdsdagePage({ year }: { year: number }) {
  const otherYears = ARBEJDSDAGE_YEARS.filter((y) => y !== year);
  const s = yearSummary(year);
  const holidays = officialHolidays(year);
  const extra = commonDaysOff(year);
  const holidayYear = HELLIGDAGE_YEARS.find((y) => y === year);

  const faq = [
    {
      question: `Hvor mange arbejdsdage er der i ${year}?`,
      answer: `Der er ${s.workdays} arbejdsdage i ${year}. Det er alle hverdage fra mandag til fredag, minus de ${s.weekdayHolidays} officielle helligdage, der falder på en hverdag. Holder du også fri på grundlovsdag, juleaftensdag og nytårsaftensdag, er tallet ${s.workdays - s.commonDaysOff}. Efter ${VACATION_DAYS} feriedage er der ${s.workdays - VACATION_DAYS} dage tilbage.`,
    },
    {
      question: `Hvor mange arbejdstimer er der i ${year}?`,
      answer: `Ved 37 timer om ugen er der ${formatHours(s.hours)} arbejdstimer i ${year} og ${formatHours(s.hoursAfterVacation)} timer efter ${VACATION_DAYS} feriedage.`,
    },
    {
      question: "Er store bededag stadig en helligdag?",
      answer:
        "Nej. Store bededag blev afskaffet som helligdag fra 2024, så den tæller som en almindelig arbejdsdag.",
    },
    {
      question: "Er grundlovsdag en fridag?",
      answer:
        "Grundlovsdag er ikke en officiel helligdag, men mange har fri eller halv fri efter overenskomst eller aftale. Det samme gælder juleaftensdag og nytårsaftensdag.",
    },
  ];

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  return (
    <SEOPageLayout
      title={`Arbejdsdage ${year}`}
      showHeroCta={false}
      subtitle={`Der er ${s.workdays} arbejdsdage i ${year} før ferie. De ${s.weekdayHolidays} helligdage på hverdage er trukket fra. Ved 37 timer om ugen svarer det til ${formatHours(s.hours)} arbejdstimer.`}
      jsonLd={faqSchema}
      faqItems={faq}
      relatedLinks={[
        {
          href: hoursPath(year),
          title: `Arbejdstimer ${year}`,
          description: `Timer i ${year} ved 30, 32, 35, 37 og 40 t/uge.`,
        },
        {
          href: "/arbejdstimer-pr-maaned",
          title: "Arbejdstimer pr. måned",
          description: "Timer i en gennemsnitsmåned og ved deltid.",
        },
        ...otherYears.map((y) => ({
          href: yearPath(y),
          title: `Arbejdsdage ${y}`,
          description: `Arbejdsdage og helligdage i ${y}.`,
        })),
        {
          href: "/arbejdstimer-beregner",
          title: "Arbejdstimer-beregner",
          description: "Beregn timer mellem to klokkeslæt.",
        },
        ...CALCULATOR_LINKS,
      ]}
      ctaTitle="Registrér de dage, du faktisk arbejder"
      ctaSubtitle="TimeTrack holder styr på timer, ferie og fravær. Gratis at starte."
    >
      <section className="px-4 pb-16 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-4xl">
          <a
            href="#helligdage"
            className="font-medium text-tt-gran underline underline-offset-4"
          >
            Se alle danske helligdage i {year}
          </a>
          <h2 className="mt-6 text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Arbejdsdage pr. måned i {year}
          </h2>
          <div className="mt-6">
            <WorkdaysTable year={year} />
          </div>
          <p className="mt-3 text-sm text-gray-500">
            * Grundlovsdag, juleaftensdag og nytårsaftensdag, når de falder på
            en hverdag. De er ikke helligdage og tæller med som arbejdsdage.
          </p>

          <div className="mt-10 border-t border-tt-streg pt-6">
            <h2 className="text-xl font-semibold tracking-tight text-gray-900">
              Timeseddel for en måned i {year}
            </h2>
            <p className="mt-2 max-w-[60ch] leading-relaxed text-gray-700">
              Dato, ugedag, helligdage og norm ved 37 timer om ugen er udfyldt.
              Skriv dine timer i Excel, og hent filen ind i TimeTrack, når du
              vil have dem samlet pr. kunde.
            </p>
            <div className="mt-4">
              <MonthTimesheet tool="arbejdsdage" year={year} />
            </div>
          </div>

          <h2 className="mt-16 text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Arbejdsdage måned for måned i {year}
          </h2>
          <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {MONTH_NAMES.map((name, m) => (
              <li key={name}>
                <Link
                  href={monthPath(year, m)}
                  className="block rounded-xl border border-gray-200 px-4 py-3 text-sm font-medium text-brand-700 hover:border-brand-300"
                >
                  {name} {year}
                </Link>
              </li>
            ))}
          </ul>

          <h2
            id="helligdage"
            className="mt-16 scroll-mt-24 text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl"
          >
            Helligdage i {year}
          </h2>
          {holidayYear && (
            <p className="mt-3 text-gray-700">
              <Link
                href={holidayPath(holidayYear)}
                className="font-medium text-brand-700 underline"
              >
                Helligdage {holidayYear} med dato og ugedag
              </Link>
            </p>
          )}
          <ul className="mt-6 divide-y divide-gray-100 rounded-2xl border border-gray-200">
            {holidays.map((h) => (
              <li
                key={h.date}
                className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
              >
                <span className="font-medium text-gray-900">{h.name}</span>
                <span className="text-gray-600">
                  {WEEKDAY_NAMES[weekdayOf(h.date)]} {formatDate(h.date)}
                  {isWeekend(h.date) ? (
                    <span className="ml-2 text-gray-600">(weekend)</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>

          <HolidayCalendar year={year} />

          <h2 className="mt-16 text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
            Dage, mange har fri
          </h2>
          <p className="mt-3 text-gray-600">
            Disse dage er ikke officielle helligdage, men mange har fri eller
            halv fri. Tjek din overenskomst eller kontrakt.
          </p>
          <ul className="mt-6 divide-y divide-gray-100 rounded-2xl border border-gray-200">
            {extra.map((h) => (
              <li
                key={h.date}
                className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
              >
                <span className="font-medium text-gray-900">{h.name}</span>
                <span className="text-gray-600">
                  {WEEKDAY_NAMES[weekdayOf(h.date)]} {formatDate(h.date)}
                </span>
              </li>
            ))}
          </ul>

          <p className="mt-12 leading-relaxed text-gray-700">
            Påsken og de dage, der følger den, er beregnet. <HolidayLawSource />{" "}
            Vil du samle{" "}
            <Link
              href="/tidsregistrering"
              className="font-medium text-brand-700 underline"
            >
              tidsregistrering for medarbejdere
            </Link>
            , ferie og fravær, kan{" "}
            <Link
              href="/virksomheder"
              className="font-medium text-brand-700 underline"
            >
              TimeTrack til virksomheder
            </Link>{" "}
            hente helligdagene automatisk og regne normtid, flex og feriesaldo
            ud for hver medarbejder. Eller{" "}
            <Link
              href="/arbejdstimer-beregner"
              className="font-medium text-brand-700 underline"
            >
              beregn dine timer i timeberegneren
            </Link>
            .
          </p>
        </div>
      </section>
    </SEOPageLayout>
  );
}
