"use client";

import { MapPin } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { mapsUrl } from "@/lib/jobs/calc";
import type { JobTimesheetSnapshot } from "@/lib/jobs/timesheet-snapshot";
import { formatDate, formatNumber } from "./shared";

/**
 * Timesedlens indhold, som kunden ser det: på håndværkerens telefon, via
 * linket og i appen. Ingen priser, kun timer, materialer og kørsel.
 */
export function TimesheetView({
  snapshot,
  periodStart,
  periodEnd,
}: {
  snapshot: JobTimesheetSnapshot;
  periodStart: string;
  periodEnd: string;
}) {
  const t = useTranslations("jobs");
  const locale = useLocale();

  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="text-base font-semibold text-gray-900 dark:text-white">
          {snapshot.projectName}
        </p>
        <p className="text-gray-600 dark:text-gray-400">
          {[snapshot.companyName, snapshot.clientName]
            .filter(Boolean)
            .join(", ")}
        </p>
        {snapshot.siteAddress && (
          <a
            href={mapsUrl(snapshot.siteAddress)}
            target="_blank"
            rel="noreferrer"
            className="mt-1 inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-400"
          >
            <MapPin className="h-4 w-4" aria-hidden="true" />
            {snapshot.siteAddress}
          </a>
        )}
        <p className="mt-1 text-gray-600 dark:text-gray-400">
          {t("timesheet.period", {
            from: formatDate(locale, periodStart),
            to: formatDate(locale, periodEnd),
          })}
        </p>
      </div>

      <table className="w-full text-left">
        <caption className="mb-1 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
          {t("timesheet.timeHeading")}
        </caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">{t("common.date")}</th>
            <th scope="col">{t("timesheet.work")}</th>
            <th scope="col">{t("timesheet.hours")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {snapshot.time.map((row) => (
            <tr key={row.id}>
              <td className="whitespace-nowrap py-1.5 pr-3 align-top text-gray-600 dark:text-gray-400">
                {formatDate(locale, row.date)}
              </td>
              <td className="py-1.5 pr-3 text-gray-900 dark:text-white">
                {row.description || t("timesheet.noDescription")}
                {row.employee && (
                  <span className="block text-xs text-gray-500">
                    {row.employee}
                  </span>
                )}
              </td>
              <td className="py-1.5 text-right align-top tabular-nums text-gray-900 dark:text-white">
                {formatNumber(locale, row.hours)}
              </td>
            </tr>
          ))}
          {snapshot.time.length === 0 && (
            <tr>
              <td colSpan={3} className="py-1.5 text-gray-500">
                {t("timesheet.noTime")}
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <td
              colSpan={2}
              className="pt-2 font-semibold text-gray-900 dark:text-white"
            >
              {t("timesheet.totalHours")}
            </td>
            <td className="pt-2 text-right font-semibold tabular-nums text-gray-900 dark:text-white">
              {formatNumber(locale, snapshot.totals.hours)}
            </td>
          </tr>
        </tfoot>
      </table>

      {snapshot.materials.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {t("timesheet.materialsHeading")}
          </p>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {snapshot.materials.map((m) => (
              <li key={m.id} className="flex justify-between gap-3 py-1.5">
                <span className="text-gray-900 dark:text-white">
                  {m.description}
                </span>
                <span className="shrink-0 tabular-nums text-gray-600 dark:text-gray-400">
                  {formatNumber(locale, m.quantity)}{" "}
                  {m.unit ? t(`units.${m.unit}` as "units.stk") : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {snapshot.mileage.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {t("timesheet.mileageHeading")}
          </p>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {snapshot.mileage.map((m) => (
              <li key={m.id} className="flex justify-between gap-3 py-1.5">
                <span className="text-gray-900 dark:text-white">
                  {formatDate(locale, m.date)}
                  {m.route ? `, ${m.route}` : ""}
                </span>
                <span className="shrink-0 tabular-nums text-gray-600 dark:text-gray-400">
                  {t("mileage.kmValue", { km: formatNumber(locale, m.km, 1) })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
