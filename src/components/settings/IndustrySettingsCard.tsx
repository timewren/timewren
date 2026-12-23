"use client";

import { Car, Hammer } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { useModules } from "@/hooks/useModules";
import { stateMileageRate } from "@/lib/jobs/mileage-rates";
import { INDUSTRIES, type Industry } from "@/lib/org/industry";
import { copenhagenToday } from "@/lib/time/copenhagen";
import { trpc } from "@/providers/trpc-provider";

/**
 * Branche og kørselssats (Indstillinger → Virksomhed). Branchen styrer kun
 * standarder (ordet "sag" og hvilke felter der vises åbne), aldrig adgang.
 * Tom kørselssats = statens takst for turens år (src/lib/jobs/mileage-rates.ts).
 */
export function IndustrySettingsCard({ canManage }: { canManage: boolean }) {
  const t = useTranslations("jobs");
  const id = useId();
  const utils = trpc.useUtils();
  const { industry, mileageRatePerKm, isPlaceholder } = useModules();
  const [rate, setRate] = useState("");
  const today = copenhagenToday();
  const stateRate = stateMileageRate(today).replace(".", ",");

  useEffect(() => {
    if (!isPlaceholder) setRate(mileageRatePerKm?.replace(".", ",") ?? "");
  }, [mileageRatePerKm, isPlaceholder]);

  const setIndustry = trpc.organization.setIndustry.useMutation({
    onSuccess: () => {
      toast.success(t("settings.saved"));
      void utils.organization.getCurrent.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const setMileageRate = trpc.organization.setMileageRate.useMutation({
    onSuccess: () => {
      toast.success(t("settings.saved"));
      void utils.organization.getCurrent.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="rounded-xl border border-gray-200/80 bg-white p-6 dark:border-gray-800 dark:bg-gray-900">
      <fieldset disabled={!canManage || isPlaceholder} className="space-y-6">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
            <Hammer className="h-4 w-4 text-gray-400" aria-hidden="true" />
            {t("settings.industryTitle")}
          </h2>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {t("settings.industryHint")}
          </p>
          <label htmlFor={`${id}-industry`} className="sr-only">
            {t("settings.industryLabel")}
          </label>
          <select
            id={`${id}-industry`}
            value={industry ?? ""}
            onChange={(e) =>
              setIndustry.mutate({
                industry: (e.target.value || null) as Industry | null,
              })
            }
            className="mt-3 min-h-11 w-full max-w-sm rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 sm:min-h-9 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          >
            <option value="">{t("settings.industryNone")}</option>
            {INDUSTRIES.map((key) => (
              <option key={key} value={key}>
                {t(`industry.${key}`)}
              </option>
            ))}
          </select>
        </div>

        <form
          id="koersel"
          className="scroll-mt-20"
          onSubmit={(e) => {
            e.preventDefault();
            setMileageRate.mutate({ ratePerKm: rate.trim() || null });
          }}
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
            <Car className="h-4 w-4 text-gray-400" aria-hidden="true" />
            {t("settings.mileageTitle")}
          </h2>
          <label
            htmlFor={`${id}-rate`}
            className="mt-3 mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            {t("settings.mileageLabel")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id={`${id}-rate`}
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              placeholder={stateRate}
              pattern="^\d{1,3}([.,]\d{1,2})?$"
              aria-describedby={`${id}-rate-hint`}
              className="min-h-11 w-32 rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 sm:min-h-9 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
            />
            <span className="text-sm text-gray-600 dark:text-gray-400">
              {t("settings.mileageUnit")}
            </span>
            <Button type="submit" isLoading={setMileageRate.isPending}>
              {t("settings.save")}
            </Button>
          </div>
          <p
            id={`${id}-rate-hint`}
            className="mt-2 max-w-prose text-sm text-gray-500 dark:text-gray-400"
          >
            {t("settings.mileageHint", {
              rate: stateRate,
              year: today.slice(0, 4),
            })}{" "}
            <a
              href="https://skat.dk/satser"
              target="_blank"
              rel="noreferrer"
              className="text-brand-700 underline dark:text-brand-400"
            >
              {t("settings.mileageSource")}
            </a>
          </p>
        </form>
      </fieldset>
    </div>
  );
}
