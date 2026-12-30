import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { CampaignLink } from "@/components/marketing/CampaignLink";
import { FAQAccordion } from "@/components/marketing/FAQAccordion";
import { FounderNote } from "@/components/marketing/FounderNote";
import { mk } from "@/components/marketing/mk";
import { PlanComparison } from "@/components/marketing/PlanComparison";
import { TestimonialQuote } from "@/components/marketing/TestimonialQuote";
import { TrustBadge } from "@/components/marketing/TrustBadge";
import { Navigation } from "@/components/Navigation";
import { playStoreUrl } from "@/lib/app-stores";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
  PRIVAT_MAX_ACTIVE_CLIENTS,
} from "@/lib/billing/plan-caps";
import type { PlanTier } from "@/lib/config";
import {
  appLinkHref,
  BUSINESS_BASE_PRICE_MONTHLY,
  BUSINESS_BASE_PRICE_YEARLY,
  BUSINESS_INCLUDED_SEATS,
  BUSINESS_MAX_SEATS,
  TEAM_BASE_PRICE_MONTHLY,
  TEAM_BASE_PRICE_YEARLY,
  TEAM_INCLUDED_SEATS,
  TEAM_MAX_SEATS,
} from "@/lib/config";
import { planKeys } from "@/lib/marketing/plan-features";
import {
  AFTER_TRIAL_SOLO,
  AFTER_TRIAL_TEAM,
  FREE_LIMITS,
  kr,
  MINIMUM_PURCHASE,
  NO_STRINGS,
  PLAN_PRICES,
  TRIAL_DAYS,
  VAT_NOTE,
} from "@/lib/marketing/pricing-copy";

/** Android nævnes, så længe appen er offentlig i Google Play. */
const MOBILE_APPS = playStoreUrl("timetrack")
  ? "iPhone, iPad og Android"
  : "iPhone og iPad";

const DESCRIPTION = `Priser på TimeTrack: Gratis, Privat ${PLAN_PRICES.privat.price}, Selvstændig ${PLAN_PRICES.selvstaendig.price}, Team ${MINIMUM_PURCHASE.team} og Virksomhed ${MINIMUM_PURCHASE.virksomhed}. Ekskl. moms. Prøv planen gratis i ${TRIAL_DAYS} dage uden betalingskort.`;

const SEATS_ANSWER = `Team koster ${PLAN_PRICES.team.price} (${PLAN_PRICES.team.extra}, op til ${TEAM_MAX_SEATS}). Virksomhed koster ${PLAN_PRICES.virksomhed.price} (${PLAN_PRICES.virksomhed.extra}). Er I flere end ${BUSINESS_MAX_SEATS}, så skriv til mig. ${VAT_NOTE}`;

const DATA_ANSWER =
  "Databasen ligger hos Hetzner i Tyskland, og filer og backup hos Hetzner i Finland. Enkelte underleverandører er amerikanske, fx Resend, som gemmer vores mails i USA.";

export const metadata: Metadata = {
  title: "Priser",
  description: DESCRIPTION,
  openGraph: {
    images: ["/opengraph-image"],
    title: "Priser",
    description: DESCRIPTION,
  },
  alternates: { canonical: "/pricing" },
};

type Row = {
  tier: PlanTier;
  forWho: string;
  extraLines: string[];
  features: string[];
  signup: string;
  highlight?: boolean;
};

const comparison = {
  title: "Sammenlign planerne",
  intro:
    "Alle planer har de samme funktioner. Forskellen er, hvor mange brugere og aktive kunder der er plads til. En administrator kan slå moduler til og styre, hvem der har adgang. Microsoft Entra og integrationer kræver, at udbyderen er sat op i TimeTrack.",
  choose: "Vælg en plan",
  feature: "Funktion",
  yes: "Med i planen",
  no: "Ikke med i planen",
  unlimited: "Ubegrænset",
  capacity: "Plads i planen",
  users: "Brugere",
  clients: "Aktive kunder",
  time: "Tidsregistrering",
  timer: "Start og stop timeren",
  manual: "Registrér timer manuelt",
  tasks: "Opgaver og pomodoro-timer",
  work: "Kunder og projekter",
  projects: "Projekter pr. kunde",
  rates: "Timepriser pr. kunde og projekt",
  portal: "Kundeportal",
  packages: "Klippekort",
  prepaid: "Træk timer fra klippekort",
  balance: "Vis kunden restsaldoen",
  billing: "Fakturering og integrationer",
  invoices: "Fakturaer fra registrerede timer",
  accounting: "Billy, Dinero og e-conomic",
  calendar: "Kalender via iCloud",
  reporting: "Rapporter og eksport",
  reports: "Timer pr. kunde og projekt",
  exportFiles: "Eksport til PDF og CSV",
  api: "API og MCP",
  apps: "Apps",
  web: "Webapp",
  desktop: "App til Windows og macOS",
  ios: `App til ${MOBILE_APPS}`,
  extension: "Browserudvidelse",
  teamwork: "Team og godkendelser",
  invite: "Invitér kolleger",
  shared: "Del kunder og projekter",
  approvals: "Godkendelse af timer",
  staff: "Personale og arbejdstid",
  attendance: "Check ind og ud",
  leave: "Ferie og fravær",
  flex: "Flekssaldo",
  payroll: "Løneksport",
  security: "Sikkerhed og login",
  twoFactor: "Totrinsbekræftelse (2FA)",
  passkeys: "Adgangsnøgler (passkeys)",
  entra: "Microsoft Entra ID (SSO), når det er aktiveret",
  service: "Support og data",
  support: "Support på mail",
  backup: "Backup",
  data: "Hent en kopi af dine data",
};

const ROWS: Row[] = [
  {
    tier: "solo",
    forWho: "Til selvstændige",
    extraLines: [PLAN_PRICES.selvstaendig.extra ?? ""],
    features: [
      "Én bruger og ubegrænset antal kunder",
      "Timepriser pr. kunde og projekt",
      "Klippekort med saldo i kundeportalen",
      "Fakturér dine registrerede timer",
      "Billy, Dinero og e-conomic",
      "Rapporter som PDF og CSV",
    ],
    signup: "/register?plan=solo",
    highlight: true,
  },
  {
    tier: "team",
    forWho: "Til små bureauer og teams",
    extraLines: [
      `Fra ${kr(TEAM_BASE_PRICE_MONTHLY)}/md. for ${TEAM_INCLUDED_SEATS} brugere, eller ${kr(TEAM_BASE_PRICE_YEARLY)}/år`,
      `Op til ${TEAM_MAX_SEATS} brugere`,
    ],
    features: [
      "Fælles kunder, projekter og klippekort",
      "Timepriser pr. medarbejder",
      "Teamets timer pr. dag og uge",
      "Godkendelse af timer",
      "Integration med Billy, Dinero og e-conomic",
      "API og MCP",
    ],
    signup: "/register?plan=team",
  },
  {
    tier: "business",
    forWho: "Til virksomheder med lovkravet",
    extraLines: [
      `Fra ${kr(BUSINESS_BASE_PRICE_MONTHLY)}/md. for ${BUSINESS_INCLUDED_SEATS} brugere, eller ${kr(BUSINESS_BASE_PRICE_YEARLY)}/år`,
      `Flere end ${BUSINESS_MAX_SEATS} brugere: skriv til mig`,
    ],
    features: [
      "Personalemodulet er slået til fra start",
      "Check ind og ud",
      "Ferie, fravær og flekssaldo",
      "Godkendelse af timer og løneksport",
      "Login med Microsoft Entra ID (SSO)",
      "Fælles kunder og projekter",
    ],
    signup: "/register?plan=business",
  },
  {
    tier: "privat",
    forWho: "Til privatpersoner",
    extraLines: [PLAN_PRICES.privat.extra ?? ""],
    features: [
      `Én bruger og op til ${PRIVAT_MAX_ACTIVE_CLIENTS} aktive kunder`,
      "Timer og manuel registrering",
      "Opgaver og projekter",
      "Klippekort med restsaldo",
      "Fakturaer og rapporter",
      `App til ${MOBILE_APPS}`,
    ],
    signup: "/register?plan=privat",
  },
  {
    tier: "free",
    forWho: "Til at komme i gang",
    extraLines: [],
    features: [
      `Op til ${FREE_MAX_SEATS} brugere og ${FREE_MAX_ACTIVE_CLIENTS} aktive kunder`,
      "Registrér tid i browseren eller appen",
      "Del projekter med kolleger",
      "Klippekort og kundeportal",
      "Fakturaer fra registrerede timer",
      "Eksport til PDF og CSV",
    ],
    signup: "/register",
  },
];

const faqItems = [
  {
    question: `Hvad sker der efter de ${TRIAL_DAYS} dage?`,
    answer: (
      <>
        <p>
          {AFTER_TRIAL_SOLO} {FREE_LIMITS}
        </p>
        <p className="mt-2">{AFTER_TRIAL_TEAM}</p>
      </>
    ),
  },
  {
    question: "Er der binding?",
    answer:
      "Nej, ikke på månedsabonnementet. Du kan opsige, når du vil, og fortsætter så på Gratis uden at miste data. Betaler du for et år ad gangen, svarer prisen til 10 måneder.",
  },
  {
    question: "Hvilken plan skal et bureau prøve?",
    answer: `Team. I prøver Team gratis i ${TRIAL_DAYS} dage, og det koster bagefter ${PLAN_PRICES.team.price}, ${PLAN_PRICES.team.extra}.`,
  },
  { question: "Hvad koster ekstra brugere?", answer: SEATS_ANSWER },
  {
    question: "Kan jeg skifte plan senere?",
    answer:
      "Ja. Start alene på Selvstændig. Får du brug for flere hænder, skifter du til Team under Indstillinger → Abonnement og inviterer dem derfra. Dine kunder, projekter og klippekort bliver på samme konto.",
  },
  {
    question: "Skal jeg bruge Billy eller Dinero?",
    answer:
      "Nej. Du kan bruge TimeTrack uden integrationer og hente timerne som PDF og CSV.",
  },
  {
    question: "Hvor ligger mine data?",
    answer: (
      <>
        {DATA_ANSWER}{" "}
        <Link className={mk.link} href="/tillid">
          Se databehandlere, backup og sletning
        </Link>
        .
      </>
    ),
  },
];

const faqSchema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: [
    {
      "@type": "Question",
      name: `Hvad sker der efter de ${TRIAL_DAYS} dage?`,
      acceptedAnswer: {
        "@type": "Answer",
        text: `${AFTER_TRIAL_SOLO} ${FREE_LIMITS} ${AFTER_TRIAL_TEAM}`,
      },
    },
    {
      "@type": "Question",
      name: "Er der binding?",
      acceptedAnswer: {
        "@type": "Answer",
        text: "Nej, ikke på månedsabonnementet. Du kan opsige, når du vil.",
      },
    },
    {
      "@type": "Question",
      name: "Hvad koster ekstra brugere?",
      acceptedAnswer: { "@type": "Answer", text: SEATS_ANSWER },
    },
    {
      "@type": "Question",
      name: "Hvor ligger mine data?",
      acceptedAnswer: { "@type": "Answer", text: DATA_ANSWER },
    },
  ],
};

export default function PricingPage() {
  return (
    <div className={mk.page}>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <Navigation />

      <main>
        <section className="pt-28 pb-12 sm:pt-36 sm:pb-16">
          <div className={mk.wrap}>
            <TrustBadge />
            <h1 className={`${mk.h1Small} mt-4 max-w-4xl`}>
              Prøv den plan, der passer, gratis i {TRIAL_DAYS} dage
            </h1>
            <p className={`${mk.lead} mt-6 max-w-2xl`}>
              {AFTER_TRIAL_SOLO} {VAT_NOTE}
            </p>
            <a
              href="#compare"
              className={`${mk.link} mt-4 inline-flex min-h-11 items-center`}
            >
              Sammenlign alle fem planer
            </a>
          </div>
        </section>

        <section aria-label="Planer" className="pb-16">
          <div className={mk.wrap}>
            <ul className="border-t border-tt-streg">
              {ROWS.map((r) => {
                const p = PLAN_PRICES[planKeys[r.tier]];
                return (
                  <li
                    key={r.tier}
                    className={`-mx-4 grid gap-6 border-b border-tt-streg px-4 py-8 sm:-mx-6 sm:px-6 lg:grid-cols-[1fr_1fr_1.5fr_14rem] lg:items-start lg:gap-6 ${
                      r.highlight ? "rounded-[14px] bg-tt-gran-lys" : ""
                    }`}
                  >
                    <div>
                      <h2 className="text-2xl font-bold tracking-[-0.02em] text-tt-blaek">
                        {p.name}
                      </h2>
                      <p className="mt-1 text-tt-graa">{r.forWho}</p>
                    </div>
                    <div>
                      <p className="text-[32px] font-bold leading-none tracking-[-0.03em] text-tt-blaek">
                        {p.amount}
                        {p.unit ? (
                          <span className="ml-1.5 text-base font-medium tracking-normal text-tt-graa">
                            {p.unit}
                          </span>
                        ) : null}
                      </p>
                      {r.tier === "team" || r.tier === "business" ? (
                        <p className="mt-2 text-sm text-tt-graa">{p.extra}</p>
                      ) : null}
                      {r.extraLines.filter(Boolean).map((l) => (
                        <p key={l} className="mt-1 text-sm text-tt-graa">
                          {l}
                        </p>
                      ))}
                    </div>
                    <ul className="list-disc space-y-1.5 pl-5 text-base marker:text-tt-gran text-tt-blaek">
                      {r.features.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                    <div>
                      <CampaignLink
                        href={appLinkHref(r.signup)}
                        data-signup-location="pricing_plan"
                        data-cta=""
                        data-signup-plan={r.tier}
                        className={`w-full whitespace-normal! text-balance py-2 text-center ${r.highlight ? mk.btnPrimary : mk.btnSecondary}`}
                      >
                        {r.tier === "free"
                          ? "Opret gratis konto"
                          : `Prøv ${p.name} gratis i ${TRIAL_DAYS} dage`}
                      </CampaignLink>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className={`${mk.fine} mt-6 max-w-3xl space-y-2`}>
              <p>
                {VAT_NOTE} {NO_STRINGS}
              </p>
              <p>{AFTER_TRIAL_TEAM}</p>
              <p>
                Desktop-appen, browserudvidelsen og appen til {MOBILE_APPS} er
                med i alle planer.{" "}
                <Link href="/team-prisberegner" className={mk.link}>
                  Beregn prisen for jeres team
                </Link>
              </p>
            </div>
          </div>
        </section>

        <div className={mk.wrap}>
          <PlanComparison
            brand="timetrack"
            labels={comparison}
            names={{
              free: PLAN_PRICES.gratis.name,
              privat: PLAN_PRICES.privat.name,
              solo: PLAN_PRICES.selvstaendig.name,
              team: PLAN_PRICES.team.name,
              business: PLAN_PRICES.virksomhed.name,
            }}
            limit={(n) => (n === 1 ? "1" : `Op til ${n}`)}
          />
        </div>
        <section className={mk.section}>
          <div className={mk.wrap}>
            <TestimonialQuote excerpt="Ikke alene er systemet nemt og overskueligt at bruge, men servicen er også i top." />
          </div>
        </section>

        <section className={mk.section}>
          <div
            className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16`}
          >
            <div>
              <h2 className={mk.h2}>Spørgsmål om pris</h2>
              <FounderNote className="mt-8" />
            </div>
            <FAQAccordion title="" items={faqItems} />
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
