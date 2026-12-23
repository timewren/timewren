"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useContext } from "react";
import { appLinkHref } from "@/lib/config";
import {
  draftMinutes,
  draftText,
  rememberDraft,
} from "@/lib/marketing/calculator-draft";
import type { Calculator } from "@/lib/marketing/calculator-source";
import { CampaignLink } from "./CampaignLink";
import { mk } from "./mk";
import { UsedToolContext } from "./ToolUsageTracker";

/**
 * Næste skridt under en beregner, først når den er brugt. `minutes` er
 * resultatet, som følger med til den nye konto (calculator-draft.ts), og
 * `children` er et skridt på siden selv, fx en fil eller en anden beregner.
 */
export function CalculatorCta({
  tool,
  minutes,
  children,
}: {
  tool: Calculator;
  minutes?: number;
  children?: ReactNode;
}) {
  return useContext(UsedToolContext) === tool ? (
    <div className="col-span-full mt-5 border-t border-tt-streg">
      {children}
      <SignupLink tool={tool} minutes={minutes} />
    </div>
  ) : null;
}

/** Én række: hvad du får, og knappen til det. */
export function NextStepRow({
  text,
  children,
}: {
  text: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-5">
      <p className="max-w-[52ch] text-base leading-relaxed text-tt-blaek">
        {text}
      </p>
      {children}
    </div>
  );
}

function SignupLink({ tool, minutes }: { tool: Calculator; minutes?: number }) {
  const t = useTranslations("forms.calculator.nextStep");
  const carried = minutes === undefined ? null : draftMinutes(minutes);
  return (
    <NextStepRow
      text={carried ? t("carry", { time: draftText(carried) }) : t(tool)}
    >
      <CampaignLink
        data-signup-location="calculator_result"
        data-calculator-result=""
        href={appLinkHref(`/register?kilde=${tool}`)}
        onClick={carried ? () => rememberDraft(carried) : undefined}
        className={mk.btnSecondary}
      >
        {t("register")}
      </CampaignLink>
    </NextStepRow>
  );
}
