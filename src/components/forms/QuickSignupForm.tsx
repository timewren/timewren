"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { CampaignLink } from "@/components/marketing/CampaignLink";
import { appLinkHref } from "@/lib/config";

interface QuickSignupFormProps {
  variant?: "hero" | "footer";
}

export function QuickSignupForm({ variant = "hero" }: QuickSignupFormProps) {
  const t = useTranslations("forms");
  const isHero = variant === "hero";

  return (
    <div className="w-full space-y-4">
      <CampaignLink
        href={appLinkHref("/register")}
        className={`inline-flex w-full items-center justify-center gap-2 rounded-xl font-semibold transition hover:shadow-lg ${
          isHero
            ? "bg-brand-600 px-8 py-4 text-white hover:bg-brand-700"
            : "bg-white px-8 py-4 text-brand-700 hover:bg-brand-50"
        }`}
        data-signup-location={`quicksignup_${variant}`}
      >
        {t("quickSignup.cta")}
        <ArrowRight className="h-5 w-5" />
      </CampaignLink>
    </div>
  );
}
