"use client";

import { Download } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/dashboard-nav";
import {
  fieldClass,
  formatDate,
  formatMoney,
  formatNumber,
  labelClass,
  todayStr,
} from "@/components/jobs/shared";
import { Button } from "@/components/ui";
import { trpc } from "@/providers/trpc-provider";

function monthStart(dateStr: string) {
  return `${dateStr.slice(0, 7)}-01`;
}

/**
 * Kørselsoversigt til skattefri godtgørelse: ture pr. medarbejder for en
 * periode med km, sats og beløb, og CSV til lønsystemet. Ejere og admins ser
 * alle; medarbejdere ser deres egne ture.
 */
export default function MileagePage() {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const id = useId();
  const today = todayStr();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.jobs.mileage.report.useQuery({ from, to });
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      const file = await utils.jobs.mileage.exportCsv.fetch({ from, to });
      const blob = new Blob([file.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("mileage.exportFailed"));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader
        title={t("mileage.overviewTitle")}
        description={t("mileage.overviewDescription")}
      />

      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={`${id}-from`} className={labelClass}>
            {t("timesheet.from")}
          </label>
          <input
            id={`${id}-from`}
            type="date"
            className={fieldClass}
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor={`${id}-to`} className={labelClass}>
            {t("timesheet.to")}
          </label>
          <input
            id={`${id}-to`}
            type="date"
            className={fieldClass}
            value={to}
            min={from}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          leftIcon={<Download className="h-4 w-4" />}
          isLoading={downloading}
          disabled={!data || data.trips.length === 0}
          onClick={download}
        >
          {t("mileage.exportCsv")}
        </Button>
      </div>

      <section
        aria-labelledby={`${id}-employees`}
        className="rounded-xl border border-gray-200/80 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
      >
        <h2
          id={`${id}-employees`}
          className="mb-3 text-sm font-semibold text-gray-900 dark:text-white"
        >
          {t("mileage.perEmployee")}
        </h2>
        {isLoading ? (
          <p className="text-sm text-gray-500">{t("common.loading")}</p>
        ) : data && data.employees.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                <th scope="col" className="py-1 font-medium">
                  {t("csvHeaders.employee")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("mileage.trips")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("mileage.km")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("csvHeaders.amount")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {data.employees.map((e) => (
                <tr key={e.userId}>
                  <td className="py-2 text-gray-900 dark:text-white">
                    {e.userName}
                  </td>
                  <td className="py-2 text-right tabular-nums">{e.trips}</td>
                  <td className="py-2 text-right tabular-nums">
                    {formatNumber(locale, e.km, 1)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {formatMoney(locale, e.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold text-gray-900 dark:text-white">
                <td className="pt-2">{t("mileage.totalLabel")}</td>
                <td className="pt-2 text-right tabular-nums">
                  {data.trips.length}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {formatNumber(locale, data.totalKm, 1)}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {formatMoney(locale, data.totalAmount)}
                </td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {t("mileage.emptyPeriod")}
          </p>
        )}
      </section>

      {data && data.trips.length > 0 && (
        <section
          aria-labelledby={`${id}-trips`}
          className="rounded-xl border border-gray-200/80 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
        >
          <h2
            id={`${id}-trips`}
            className="mb-3 text-sm font-semibold text-gray-900 dark:text-white"
          >
            {t("mileage.tripsHeading")}
          </h2>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {data.trips.map((trip) => (
              <li key={trip.id} className="flex justify-between gap-3 py-2">
                <span className="min-w-0 text-sm text-gray-900 dark:text-white">
                  {formatDate(locale, trip.date)}, {trip.userName}
                  <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                    {[trip.fromAddress, trip.toAddress]
                      .filter(Boolean)
                      .join(" → ") ||
                      trip.purpose ||
                      ""}
                    {trip.projectName ? `, ${trip.projectName}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-right text-sm tabular-nums">
                  {t("mileage.kmValue", {
                    km: formatNumber(locale, trip.km, 1),
                  })}
                  <span className="block text-xs text-gray-500">
                    {formatMoney(locale, trip.amount)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
