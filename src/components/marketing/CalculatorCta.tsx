"use client";

import { useTranslations } from "next-intl";
import { useContext } from "react";
import { appLinkHref } from "@/lib/config";
import type { Calculator } from "@/lib/marketing/calculator-source";
import { CampaignLink } from "./CampaignLink";
import { mk } from "./mk";
import { UsedToolContext } from "./ToolUsageTracker";

export function CalculatorCta({ tool }: { tool: Calculator }) {
  return useContext(UsedToolContext) === tool ? (
    <SignupLink tool={tool} />
  ) : null;
}

function SignupLink({ tool }: { tool: Calculator }) {
  const t = useTranslations("forms.calculator.nextStep");
  return (
    <div className="col-span-full mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-tt-streg pt-5">
      <p className="max-w-[52ch] text-base leading-relaxed text-tt-blaek">
        {t(tool)}
      </p>
      <CampaignLink
        data-signup-location="calculator_result"
        data-calculator-result=""
        href={appLinkHref(`/register?kilde=${tool}`)}
        className={mk.btnSecondary}
      >
        {t("register")}
      </CampaignLink>
    </div>
  );
}
