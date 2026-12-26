"use client";

import { FileText } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  CompanyProfileRequired,
  isCompanyProfileRequiredError,
} from "@/components/invoices/CompanyProfileRequired";
import { MissingRateNotice } from "@/components/invoices/MissingRateNotice";
import { Button } from "@/components/ui";
import { useProjectTerm } from "@/hooks/useProjectTerm";
import { trpc } from "@/providers/trpc-provider";
import { fieldClass, formatMoney, JobCard, labelClass } from "./shared";

type Choice = "time_and_materials" | "fixed_price" | "on_account";

/**
 * Fakturér sagen uden dobbeltarbejde: "tid og materialer" samler ufaktureret
 * tid, materialer og kørsel i én kladde; "fast pris" bruger sagens faste pris;
 * "a conto" fakturerer et delbeløb. Kladden åbnes bagefter som alle andre.
 */
export function JobInvoiceSection({
  projectId,
  fixedPrice,
  hasClient,
}: {
  projectId: string;
  fixedPrice: string | null;
  hasClient: boolean;
}) {
  const t = useTranslations("jobs");
  const { term } = useProjectTerm();
  const locale = useLocale();
  const id = useId();
  const router = useRouter();
  const [choice, setChoice] = useState<Choice>(
    fixedPrice ? "fixed_price" : "time_and_materials",
  );
  const [onAccount, setOnAccount] = useState("");
  const [includeExtras, setIncludeExtras] = useState(false);

  const input = {
    projectId,
    mode:
      choice === "time_and_materials"
        ? ("time_and_materials" as const)
        : ("fixed_price" as const),
    onAccountAmount: choice === "on_account" && onAccount ? onAccount : null,
    includeExtras: choice !== "time_and_materials" ? includeExtras : undefined,
  };
  const ready =
    hasClient &&
    (choice !== "on_account" || onAccount !== "") &&
    (choice !== "fixed_price" || Boolean(fixedPrice));
  const { data: preview, isFetching } = trpc.jobs.invoicing.preview.useQuery(
    input,
    { enabled: ready },
  );
  const [needsCompanyProfile, setNeedsCompanyProfile] = useState(false);
  const createDraft = trpc.jobs.invoicing.createDraft.useMutation({
    onSuccess: ({ invoice }) => {
      toast.success(t("invoice.created"));
      router.push(`/dashboard/invoices/${invoice.id}`);
    },
    onError: (e) => {
      // Den første faktura kræver virksomhedsoplysningerne: vis vejen dertil
      if (isCompanyProfileRequiredError(e)) {
        setNeedsCompanyProfile(true);
        return;
      }
      toast.error(e.message);
    },
  });

  const counts = preview
    ? {
        time: preview.lines.filter((l) => l.lineKind === "time").length,
        materials: preview.lines.filter((l) => l.lineKind === "material")
          .length,
        mileage: preview.lines.filter((l) => l.lineKind === "mileage").length,
      }
    : null;

  return (
    <JobCard
      id={`${id}-title`}
      icon={<FileText className="h-4 w-4" />}
      title={t("invoice.title", { term })}
    >
      {!hasClient ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t("invoice.needsClient", { term })}
        </p>
      ) : (
        <div className="space-y-3">
          <fieldset>
            <legend className="sr-only">
              {t("invoice.modeLegend", { term })}
            </legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {(
                ["time_and_materials", "fixed_price", "on_account"] as const
              ).map((value) => (
                <label
                  key={value}
                  className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${
                    choice === value
                      ? "border-brand-500 bg-brand-50 dark:bg-tt-gran-lys"
                      : "border-gray-200 dark:border-gray-700"
                  }`}
                >
                  <input
                    type="radio"
                    name={`${id}-mode`}
                    value={value}
                    checked={choice === value}
                    onChange={() => setChoice(value)}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    <span className="block font-medium text-gray-900 dark:text-white">
                      {t(`invoice.mode.${value}`)}
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      {t(`invoice.modeHint.${value}`, { term })}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {choice === "fixed_price" && !fixedPrice && (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              {t("invoice.noFixedPrice", { term })}
            </p>
          )}
          {choice === "on_account" && (
            <div className="max-w-xs">
              <label htmlFor={`${id}-amount`} className={labelClass}>
                {t("invoice.onAccountAmount")}
              </label>
              <input
                id={`${id}-amount`}
                className={fieldClass}
                inputMode="decimal"
                value={onAccount}
                onChange={(e) => setOnAccount(e.target.value)}
                placeholder="0,00"
              />
            </div>
          )}
          {choice !== "time_and_materials" && (
            <label className="flex min-h-11 items-center gap-2 text-sm text-gray-700 sm:min-h-8 dark:text-gray-300">
              <input
                type="checkbox"
                checked={includeExtras}
                onChange={(e) => setIncludeExtras(e.target.checked)}
                className="h-5 w-5"
              />
              {t("invoice.includeExtras")}
            </label>
          )}

          {ready && preview && (
            <div className="rounded-lg bg-gray-50 p-3 text-sm dark:bg-gray-800/50">
              {counts && choice === "time_and_materials" && (
                <p className="text-gray-600 dark:text-gray-400">
                  {t("invoice.previewCounts", counts)}
                </p>
              )}
              <p className="mt-1 text-base font-semibold tabular-nums text-gray-900 dark:text-white">
                {t("invoice.previewTotal", {
                  amount: formatMoney(locale, preview.total),
                })}
              </p>
              {choice !== "time_and_materials" &&
                preview.fixedPriceRemaining !== null &&
                preview.fixedPriceInvoiced > 0 && (
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                    {t("invoice.fixedPriceStatus", {
                      invoiced: formatMoney(locale, preview.fixedPriceInvoiced),
                      remaining: formatMoney(
                        locale,
                        preview.fixedPriceRemaining,
                      ),
                    })}
                  </p>
                )}
              {preview.onAccountExceedsRemaining && (
                <p
                  role="alert"
                  className="mt-1 text-xs text-amber-700 dark:text-amber-300"
                >
                  {t("invoice.onAccountTooHigh", {
                    remaining: formatMoney(
                      locale,
                      preview.fixedPriceRemaining ?? 0,
                    ),
                  })}
                </p>
              )}
              {preview.skippedMileageCount > 0 && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                  {t("invoice.skippedMileage", {
                    count: preview.skippedMileageCount,
                  })}
                </p>
              )}
            </div>
          )}

          {ready && preview && (
            <MissingRateNotice hours={preview.hoursWithoutRate} />
          )}

          {needsCompanyProfile && <CompanyProfileRequired />}

          <Button
            type="button"
            disabled={
              !ready ||
              !preview ||
              preview.lines.length === 0 ||
              preview.onAccountExceedsRemaining
            }
            isLoading={createDraft.isPending || isFetching}
            onClick={() => createDraft.mutate(input)}
          >
            {t("invoice.create")}
          </Button>
        </div>
      )}
    </JobCard>
  );
}
