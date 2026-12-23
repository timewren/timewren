"use client";

import { Archive, Car } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { useModules } from "@/hooks/useModules";
import { useProjectTerm } from "@/hooks/useProjectTerm";
import { stateMileageRate } from "@/lib/jobs/mileage-rates";
import { trpc } from "@/providers/trpc-provider";
import {
  fieldClass,
  formatDate,
  formatMoney,
  formatNumber,
  JobCard,
  labelClass,
  todayStr,
} from "./shared";

/**
 * Kørsel på sagen: km pr. tur (fra/til er valgfrit). Satsen er
 * organisationens (Indstillinger → Virksomhed) og gemmes på turen.
 */
export function JobMileageSection({
  projectId,
  siteAddress,
  canWrite,
}: {
  projectId: string;
  siteAddress: string | null;
  canWrite: boolean;
}) {
  const t = useTranslations("jobs");
  const { term } = useProjectTerm();
  const locale = useLocale();
  const formId = useId();
  const utils = trpc.useUtils();
  const { mileageRatePerKm } = useModules();
  const { data: trips } = trpc.jobs.mileage.list.useQuery({ projectId });

  const [km, setKm] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState(siteAddress ?? "");
  const [purpose, setPurpose] = useState("");
  const [date, setDate] = useState(todayStr());
  const [billable, setBillable] = useState(true);

  const refresh = () => {
    void utils.jobs.mileage.list.invalidate({ projectId });
    void utils.jobs.summary.invalidate({ projectId });
  };
  const create = trpc.jobs.mileage.create.useMutation({
    onSuccess: () => {
      toast.success(t("mileage.added"));
      setKm("");
      setPurpose("");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const archive = trpc.jobs.mileage.archive.useMutation({
    onSuccess: () => {
      toast.success(t("mileage.archived"));
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  const totalKm = (trips ?? []).reduce((s, x) => s + Number(x.km), 0);

  return (
    <JobCard
      id={`${formId}-title`}
      icon={<Car className="h-4 w-4" />}
      title={t("mileage.title")}
      aside={
        <Link
          href="/dashboard/mileage"
          className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-400"
        >
          {t("mileage.overviewLink")}
        </Link>
      }
    >
      {!mileageRatePerKm && (
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          {t("mileage.defaultRate", {
            rate: formatMoney(locale, stateMileageRate(date || todayStr())),
          })}{" "}
          <Link
            href="/dashboard/settings/company#koersel"
            className="font-medium underline"
          >
            {t("mileage.setRate")}
          </Link>
        </p>
      )}
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!km) return;
            create.mutate({
              projectId,
              date,
              km,
              fromAddress: from || null,
              toAddress: to || null,
              purpose: purpose || null,
              billable,
            });
          }}
          className="mb-4 space-y-2"
          aria-label={t("mileage.formLabel")}
        >
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-12">
            <div className="col-span-2 sm:col-span-2">
              <label htmlFor={`${formId}-km`} className={labelClass}>
                {t("mileage.km")}
              </label>
              <input
                id={`${formId}-km`}
                className={fieldClass}
                inputMode="decimal"
                value={km}
                onChange={(e) => setKm(e.target.value)}
                placeholder="0"
                required
              />
            </div>
            <div className="col-span-4 sm:col-span-3">
              <label htmlFor={`${formId}-from`} className={labelClass}>
                {t("mileage.from")}
              </label>
              <input
                id={`${formId}-from`}
                className={fieldClass}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                placeholder={t("mileage.fromPlaceholder")}
                maxLength={300}
              />
            </div>
            <div className="col-span-6 sm:col-span-4">
              <label htmlFor={`${formId}-to`} className={labelClass}>
                {t("mileage.to")}
              </label>
              <input
                id={`${formId}-to`}
                className={fieldClass}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                maxLength={300}
              />
            </div>
            <div className="col-span-6 sm:col-span-3">
              <label htmlFor={`${formId}-date`} className={labelClass}>
                {t("common.date")}
              </label>
              <input
                id={`${formId}-date`}
                type="date"
                className={fieldClass}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-12">
            <div className="col-span-6 sm:col-span-8">
              <label htmlFor={`${formId}-purpose`} className={labelClass}>
                {t("mileage.purpose")}
              </label>
              <input
                id={`${formId}-purpose`}
                className={fieldClass}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder={t("mileage.purposePlaceholder")}
                maxLength={300}
              />
            </div>
            <label className="col-span-6 flex min-h-11 items-center gap-2 self-end text-sm text-gray-700 sm:col-span-4 sm:min-h-8 dark:text-gray-300">
              <input
                type="checkbox"
                checked={billable}
                onChange={(e) => setBillable(e.target.checked)}
                className="h-5 w-5"
              />
              {t("mileage.billable")}
            </label>
          </div>
          <Button type="submit" isLoading={create.isPending}>
            {t("mileage.add")}
          </Button>
        </form>
      )}

      {trips && trips.length > 0 ? (
        <>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {trips.map((trip) => (
              <li
                key={trip.id}
                className="flex items-start justify-between gap-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-gray-900 dark:text-white">
                    {[trip.fromAddress, trip.toAddress]
                      .filter(Boolean)
                      .join(" → ") ||
                      trip.purpose ||
                      t("mileage.trip")}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {formatDate(locale, trip.date)}
                    {trip.userName ? `, ${trip.userName}` : ""}
                    {!trip.billable && `, ${t("common.notBillable")}`}
                    {trip.invoiceId && `, ${t("common.invoiced")}`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <span className="text-right text-sm tabular-nums text-gray-900 dark:text-white">
                    {t("mileage.kmValue", {
                      km: formatNumber(locale, trip.km, 1),
                    })}
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      {formatMoney(locale, trip.amount)}
                    </span>
                  </span>
                  {canWrite && !trip.invoiceId && (
                    <button
                      type="button"
                      onClick={() => archive.mutate({ id: trip.id })}
                      aria-label={t("mileage.archive")}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 sm:h-8 sm:w-8 dark:hover:bg-gray-800"
                    >
                      <Archive className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-right text-xs tabular-nums text-gray-500 dark:text-gray-400">
            {t("mileage.total", { km: formatNumber(locale, totalKm, 1) })}
          </p>
        </>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t("mileage.empty", { term })}
        </p>
      )}
    </JobCard>
  );
}
