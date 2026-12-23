import Link from "next/link";
import type { ReactNode } from "react";
import {
  AFTER_TRIAL_SOLO_SHORT,
  PLAN_PRICES,
  type PlanKey,
  VAT_NOTE,
} from "@/lib/marketing/pricing-copy";
import { mk } from "./mk";

/**
 * Hvad det koster, og hvad Gratis rummer, på de sider, hvor folk leder efter
 * et program. Alle tal kommer fra planerne (pricing-copy.ts), så siden aldrig
 * lover noget andet end betalingen.
 */
export function PlanRows({
  title = "Hvad er gratis, og hvad koster det?",
  intro,
  plans,
  tone = "papir",
}: {
  title?: string;
  intro?: ReactNode;
  plans: PlanKey[];
  tone?: "papir" | "flade";
}) {
  return (
    <section
      className={`${mk.section} ${tone === "flade" ? "bg-tt-flade" : ""}`}
    >
      <div
        className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
      >
        <div>
          <h2 className={mk.h2}>{title}</h2>
          <p className={`${mk.body} mt-4`}>{intro ?? AFTER_TRIAL_SOLO_SHORT}</p>
        </div>
        <div>
          <dl className="border-t border-tt-streg">
            {plans.map((key) => {
              const plan = PLAN_PRICES[key];
              return (
                <div
                  key={key}
                  className="grid gap-1 border-b border-tt-streg py-5 sm:grid-cols-[220px_1fr] sm:gap-6"
                >
                  <dt className="font-semibold text-tt-blaek">
                    {plan.name}
                    <span className="block font-normal text-tt-graa">
                      {plan.price}
                    </span>
                    {plan.extra && (
                      <span className="block font-normal text-tt-graa">
                        {plan.extra}
                      </span>
                    )}
                  </dt>
                  <dd className={mk.body}>{plan.includes}.</dd>
                </div>
              );
            })}
          </dl>
          <p className={`${mk.fine} mt-4`}>
            {VAT_NOTE} Ingen binding på månedsabonnementet.{" "}
            <Link href="/pricing" className={mk.link}>
              Sammenlign alle planer
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}

/** Nummererede trin i samme mønster som FeatureRows. */
export function StepRows({
  title,
  intro,
  steps,
  children,
  tone = "papir",
}: {
  title: string;
  intro?: ReactNode;
  steps: { title: string; text: ReactNode }[];
  children?: ReactNode;
  tone?: "papir" | "flade";
}) {
  return (
    <section
      className={`${mk.section} ${tone === "flade" ? "bg-tt-flade" : ""}`}
    >
      <div
        className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
      >
        <div>
          <h2 className={mk.h2}>{title}</h2>
          {intro && <p className={`${mk.body} mt-4`}>{intro}</p>}
        </div>
        <div>
          <ol className="border-t border-tt-streg">
            {steps.map((step, i) => (
              <li
                key={step.title}
                className="grid grid-cols-[2rem_1fr] gap-3 border-b border-tt-streg py-5"
              >
                <span className="font-semibold tabular-nums text-tt-gran">
                  {i + 1}.
                </span>
                <div>
                  <h3 className="font-semibold text-tt-blaek">{step.title}</h3>
                  <p className={`${mk.body} mt-1`}>{step.text}</p>
                </div>
              </li>
            ))}
          </ol>
          {children}
        </div>
      </div>
    </section>
  );
}

/** Ét eller to skærmbilleder i fuld bredde under en overskrift. */
export function ShotSection({
  title,
  intro,
  children,
  tone = "papir",
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
  tone?: "papir" | "flade";
}) {
  return (
    <section
      className={`${mk.section} ${tone === "flade" ? "bg-tt-flade" : ""}`}
    >
      <div className={mk.wrap}>
        <h2 className={`${mk.h2} max-w-3xl`}>{title}</h2>
        {intro && <p className={`${mk.lead} mt-4 max-w-3xl`}>{intro}</p>}
        <div className="mt-10">{children}</div>
      </div>
    </section>
  );
}
