"use client";

import { Check, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useBrand } from "@/components/BrandContext";
import { PRIMARY_USES, type PrimaryUse } from "@/lib/onboarding/activation";
import { trpc } from "@/providers/trpc-provider";
import { FirstTimer } from "./FirstTimer";

export const WELCOME_BANNER_KEY = "welcome-first-timer";

export function HomeWelcome({
  showFirstTimer,
  showSurvey,
  allowExample = true,
  primaryUse,
}: {
  showFirstTimer: boolean;
  showSurvey: boolean;
  allowExample?: boolean;
  primaryUse: PrimaryUse | null;
}) {
  "use memo";
  const t = useTranslations("home.welcome");
  // Hostens brand (TimeWren på timewren.com), ikke build-brandet.
  const brand = useBrand();
  const utils = trpc.useUtils();
  const dismiss = trpc.user.dismissBanner.useMutation({
    onSuccess: () => {
      void utils.user.getDismissedBanners.invalidate();
      void utils.user.getProfile.invalidate();
    },
  });
  const setPrimaryUse = trpc.onboarding.setPrimaryUse.useMutation({
    onSuccess: (res) => {
      // Kortet kan forsvinde med svaret (når der allerede er tid), så
      // kvitteringen gives også som toast
      if (res.primaryUse) toast.success(t("thanksToast"));
      void utils.onboarding.activationStatus.invalidate();
    },
    onError: () => toast.error(t("saveFailed")),
  });

  return (
    <section
      aria-labelledby="hjem-velkomst"
      className="relative rounded-xl border border-brand-200 bg-brand-50/60 p-4 sm:p-5 dark:border-brand-600 dark:bg-tt-gran-lys"
    >
      <button
        type="button"
        onClick={() => dismiss.mutate({ key: WELCOME_BANNER_KEY })}
        disabled={dismiss.isPending}
        aria-label={t("hide")}
        className="absolute right-2 top-2 inline-flex h-11 w-11 items-center justify-center rounded-lg text-gray-600 transition-colors hover:bg-brand-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-tt-gran-lys dark:hover:text-white"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>

      <h2
        id="hjem-velkomst"
        className="pr-12 text-base font-semibold text-gray-900 dark:text-white"
      >
        {showFirstTimer ? t("title", { brand: brand.name }) : t("titleDone")}
      </h2>

      {showFirstTimer && <FirstTimer allowExample={allowExample} />}

      {!showFirstTimer && (showSurvey || primaryUse) && (
        <fieldset className="mt-4">
          <legend className="text-sm font-medium text-gray-900 dark:text-white">
            {t.rich("surveyQuestion", {
              brand: brand.name,
              muted: (chunks) => (
                <span className="font-normal text-gray-600 dark:text-gray-400">
                  {chunks}
                </span>
              ),
            })}
          </legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {PRIMARY_USES.map((use) => {
              const selected = primaryUse === use;
              return (
                <button
                  key={use}
                  type="button"
                  aria-pressed={selected}
                  disabled={setPrimaryUse.isPending}
                  onClick={() =>
                    setPrimaryUse.mutate({
                      primaryUse: selected ? null : use,
                    })
                  }
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-60 ${
                    selected
                      ? "border-brand-600 bg-tt-gran text-tt-paa-gran"
                      : "border-gray-300 bg-white text-gray-800 hover:border-brand-300 hover:bg-brand-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:border-brand-600 dark:hover:bg-tt-gran-lys"
                  }`}
                >
                  {selected && <Check className="h-4 w-4" aria-hidden="true" />}
                  {t(`primaryUse.${use}`)}
                </button>
              );
            })}
          </div>
          <p
            className="mt-2 text-xs text-gray-600 dark:text-gray-400"
            aria-live="polite"
          >
            {primaryUse ? t("thanksNote") : t("privacyNote")}
          </p>
        </fieldset>
      )}
    </section>
  );
}
