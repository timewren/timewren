import type { Metadata } from "next";
import type { ReactNode } from "react";
import { PlanComparison } from "@/components/marketing/PlanComparison";
import {
  type SiteParams,
  SiteShell,
  siteLocale,
} from "@/components/timewren-site/SiteShell";
import {
  isTimewrenYearlyEnabled,
  TIMEWREN_TRIAL_DAYS,
  TIMEWREN_YEARLY_MONTHS,
} from "@/lib/billing/timewren-stripe";
import {
  DEFAULT_CURRENCY,
  formatPrice,
  PRICE_CURRENCIES,
  type TimewrenPlan,
  timewrenPlans,
} from "@/lib/brands/timewren-pricing";
import { sitePath } from "@/lib/brands/timewren-site";
import {
  getSiteMessages,
  siteTranslator,
} from "@/lib/brands/timewren-site-copy";
import { cloudSignupUrl, siteMetadata } from "@/lib/brands/timewren-site-meta";
import type { Feature } from "@/lib/marketing/plan-features";

// Statisk pr. sprog. Fornyes, så hosts fra miljøet slår igennem
// uden nyt build (op til 5 min efter start eller ændring).
export const revalidate = 300;

export async function generateMetadata(props: SiteParams): Promise<Metadata> {
  return siteMetadata("/pricing", await siteLocale(props));
}

/*
 * Cloud faktureres i EUR (PRICE_CURRENCIES). Kommer der flere valutaer, er
 * valutavælgeren radioknapper uden JS: alle priser står i HTML'en, og CSS
 * (:has) viser den valgte (site.css, "Valutavælger"). Måned/år-vælgeren virker
 * på samme måde og vises kun, når årspriserne står i miljøet
 * (isTimewrenYearlyEnabled; siden fornyes hvert 5. minut).
 */

const highlights = {
  free: ["timer", "projects", "portal", "exportFiles"],
  privat: ["manual", "tasks", "prepaid", "invoices"],
  solo: ["rates", "balance", "accounting", "reports"],
  team: ["shared", "invite", "approvals", "api"],
  business: ["attendance", "leave", "flex", "payroll"],
} as const satisfies Record<TimewrenPlan["tier"], readonly Feature[]>;

const FAQ_KEYS = ["trial", "cancel", "vat", "move"] as const;

/** JSON i et <script>: `<` escapes, så teksten aldrig kan lukke tagget. */
function jsonLd(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}
export default async function TimewrenPricing(props: SiteParams) {
  const locale = await siteLocale(props);
  const t = siteTranslator(locale);
  const plans = timewrenPlans();
  const { comparison, plans: names } = getSiteMessages(locale).pricing;
  const selfPoints = t.raw("pricing.selfPoints") as string[];
  const cloudPoints = t.raw("pricing.cloudPoints") as string[];
  const yearly = isTimewrenYearlyEnabled();
  const intervals = yearly
    ? (["month", "year"] as const)
    : (["month"] as const);
  const freeMonths = 12 - TIMEWREN_YEARLY_MONTHS;
  const faq = [
    ...FAQ_KEYS.map((key) => ({
      q: t(`pricing.faq.${key}.q`),
      a: t(`pricing.faq.${key}.a`, { days: TIMEWREN_TRIAL_DAYS }),
    })),
    ...(yearly
      ? [
          {
            q: t("pricing.faq.yearly.q"),
            a: t("pricing.faq.yearly.a", {
              paid: TIMEWREN_YEARLY_MONTHS,
              months: freeMonths,
            }),
          },
        ]
      : []),
  ];
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
  // Hver plan har sin egen knap; onboardingen forvælger planen (?plan=) og
  // betalingsintervallet (?interval=year).
  const signupHref = (plan: TimewrenPlan, interval: "month" | "year") => {
    if (plan.tier === "free") return cloudSignupUrl();
    const q = interval === "year" ? "&interval=year" : "";
    return `${cloudSignupUrl()}?plan=${plan.tier}${q}`;
  };
  // Uden årsvælgeren står der kun månedsprisen, uden data-interval.
  const byInterval = (render: (interval: "month" | "year") => ReactNode) =>
    yearly
      ? intervals.map((i) => (
          <span key={i} data-interval={i}>
            {render(i)}
          </span>
        ))
      : render("month");

  const users = (p: TimewrenPlan) =>
    p.perUser
      ? t("pricing.users.range", { min: p.minUsers, max: p.maxUsers })
      : p.maxUsers === 1
        ? t("pricing.users.one")
        : t("pricing.users.upTo", { n: p.maxUsers });
  const clients = (p: TimewrenPlan) =>
    p.maxActiveClients === null
      ? t("pricing.clients.unlimited")
      : t("pricing.clients.upTo", { n: p.maxActiveClients });

  return (
    <SiteShell locale={locale} page="/pricing">
      <div className="wrap page-head">
        <h1>{t("pricing.title")}</h1>
        <p className="lead">{t("pricing.lead")}</p>
        <a className="compare-link" href="#compare">
          {comparison.title}
        </a>
      </div>
      <div className="wrap section" style={{ paddingTop: 0 }}>
        <div className="plans">
          <section className="plan" aria-labelledby="plan-self">
            <h2 id="plan-self">{t("pricing.selfTitle")}</h2>
            <p className="price">{t("pricing.selfPrice")}</p>
            <p className="per">{t("pricing.selfPer")}</p>
            <ul className="ticks">
              {selfPoints.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <a className="btn" href={sitePath("/self-hosting", locale)}>
              {t("pricing.selfCta")}
            </a>
          </section>

          <section className="plan cloud" aria-labelledby="plan-cloud">
            <h2 id="plan-cloud">{t("pricing.cloudTitle")}</h2>
            {yearly && (
              <fieldset className="currency interval">
                <legend>{t("pricing.interval")}</legend>
                {intervals.map((i) => (
                  <label key={i}>
                    <input
                      type="radio"
                      name="interval"
                      value={i}
                      id={`interval-${i}`}
                      defaultChecked={i === "month"}
                    />
                    <span>
                      {i === "month" ? (
                        t("pricing.intervalMonth")
                      ) : (
                        <>
                          {t("pricing.intervalYear")}{" "}
                          <em className="save">
                            {t("pricing.yearlySaving", { months: freeMonths })}
                          </em>
                        </>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {PRICE_CURRENCIES.length > 1 && (
              <fieldset className="currency">
                <legend>{t("pricing.currency")}</legend>
                {PRICE_CURRENCIES.map((c) => (
                  <label key={c}>
                    <input
                      type="radio"
                      name="currency"
                      value={c}
                      id={`currency-${c}`}
                      defaultChecked={c === DEFAULT_CURRENCY[locale]}
                    />
                    <span>{c}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <ul className="cloud-plans">
              {plans.map((plan) => (
                <li key={plan.tier} data-plan={plan.tier}>
                  <div className="row">
                    <h3>{t(`pricing.plans.${plan.tier}`)}</h3>
                    <p className="cost">
                      <span className="amount">
                        {byInterval((i) =>
                          PRICE_CURRENCIES.map((c) => (
                            <span key={c} data-currency={c}>
                              {formatPrice(
                                locale,
                                c,
                                i === "year" ? plan.yearly[c] : plan.monthly[c],
                              )}
                            </span>
                          )),
                        )}
                      </span>{" "}
                      <span className="unit">
                        {byInterval((i) =>
                          i === "year"
                            ? plan.perUser
                              ? t("pricing.perUserYear")
                              : t("pricing.perYear")
                            : plan.perUser
                              ? t("pricing.perUserMonth")
                              : t("pricing.perMonth"),
                        )}
                      </span>
                    </p>
                  </div>
                  <ul className="plan-details">
                    <li>{users(plan)}</li>
                    <li>{clients(plan)}</li>
                    {highlights[plan.tier].map((key) => (
                      <li key={key}>{comparison[key]}</li>
                    ))}
                  </ul>
                  <span className="plan-cta">
                    {/* Gratis har intet interval: én knap, ikke to ens links. */}
                    {plan.tier === "free" ? (
                      <a
                        href={signupHref(plan, "month")}
                        data-signup-plan={plan.tier}
                      >
                        {t("pricing.freeCta")}
                      </a>
                    ) : (
                      byInterval((i) => (
                        <a
                          href={signupHref(plan, i)}
                          data-signup-plan={plan.tier}
                        >
                          {plan.tier === "privat"
                            ? t("pricing.planCta", { plan: names[plan.tier] })
                            : t("pricing.trialCta", {
                                plan: names[plan.tier],
                                days: TIMEWREN_TRIAL_DAYS,
                              })}
                        </a>
                      ))
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="per">
              {t("pricing.vat")}{" "}
              {t("pricing.trial", { days: TIMEWREN_TRIAL_DAYS })}
            </p>
            <ul className="ticks">
              {cloudPoints.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <a className="btn" href={cloudSignupUrl()}>
              {t("pricing.cloudCta")}
            </a>
          </section>
        </div>
        <p className="note">{t("pricing.sameFeatures")}</p>
      </div>
      <div className="wrap">
        <PlanComparison
          brand="timewren"
          labels={comparison}
          names={names}
          limit={(n) => (n === 1 ? "1" : t("pricing.limit", { n }))}
        />
      </div>
      <section className="section band" aria-labelledby="pricing-faq-title">
        <script
          type="application/ld+json"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD fra egne tekster, `<` escapet
          dangerouslySetInnerHTML={{ __html: jsonLd(faqSchema) }}
        />
        <div className="wrap">
          <h2 id="pricing-faq-title">{t("pricing.faqTitle")}</h2>
          <div className="faq">
            {faq.map(({ q, a }) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </SiteShell>
  );
}
