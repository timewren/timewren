"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import {
  useAdminBrandFilter,
  useIncludeTestAccounts,
} from "@/components/admin/TestAccountFilter";
import {
  OTHER_SOURCE,
  stepRate,
  UNKNOWN_SOURCE,
} from "@/lib/admin/acquisition-funnel-shared";
import { trpc } from "@/providers/trpc-provider";

const PERIODS = [3, 6, 12];
const HEADINGS = ["visitors", "signups", "activated", "paying"] as const;

interface Row {
  key: string;
  label: string;
  note?: string;
  visitors?: number | null;
  signups: number;
  activated: number;
  paying: number;
}

export function AcquisitionFunnelView() {
  const t = useTranslations("adminShell.acquisitionFunnel");
  const locale = useLocale();
  const includeTestAccounts = useIncludeTestAccounts();
  const brand = useAdminBrandFilter();
  const [months, setMonths] = useState(6);
  const { data, isLoading } = trpc.admin.getAcquisitionFunnel.useQuery({
    includeTestAccounts,
    brand,
    months,
  });

  const number = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const monthName = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  function cell(value: number, previous: number | null | undefined) {
    const rate = stepRate(value, previous ?? null);
    return (
      <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-gray-900">
        {number.format(value)}
        <span className="ml-2 inline-block w-14 text-xs text-gray-500">
          {rate === null ? "" : percent.format(rate / 100)}
        </span>
      </td>
    );
  }

  function table(firstHeading: string, rows: Row[], withVisitors: boolean) {
    return (
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200 text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                {firstHeading}
              </th>
              {HEADINGS.slice(withVisitors ? 0 : 1).map((heading) => (
                <th
                  key={heading}
                  className="px-4 py-2 text-right text-xs font-medium text-gray-500"
                >
                  {t(heading)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((row) => (
              <tr key={row.key}>
                <th
                  scope="row"
                  className="px-4 py-2 text-left font-medium text-gray-900"
                >
                  {row.label}
                  {row.note && (
                    <span className="block text-xs font-normal text-gray-500">
                      {row.note}
                    </span>
                  )}
                </th>
                {withVisitors && (
                  <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-gray-900">
                    {row.visitors == null ? "–" : number.format(row.visitors)}
                  </td>
                )}
                {cell(row.signups, row.visitors)}
                {cell(row.activated, row.signups)}
                {cell(row.paying, row.activated)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-gray-900">{t("title")}</h2>
        <select
          aria-label={t("monthsLabel")}
          value={months}
          onChange={(event) => setMonths(Number(event.target.value))}
          className="rounded-md border border-gray-200 bg-white px-2 py-1 text-sm text-gray-700"
        >
          {PERIODS.map((count) => (
            <option key={count} value={count}>
              {t("months", { count })}
            </option>
          ))}
        </select>
      </div>

      {isLoading ? (
        <div className="m-4 h-48 animate-pulse rounded-lg bg-gray-100" />
      ) : !data ? (
        <p className="p-4 text-sm text-red-600">{t("error")}</p>
      ) : (
        <>
          {data.totals.signups === 0 && (
            <p className="px-4 py-3 text-sm text-gray-500">{t("empty")}</p>
          )}
          {table(
            t("cohort"),
            [
              { key: "all", label: t("all"), ...data.totals },
              ...data.cohorts.map((c) => ({
                ...c,
                key: c.month,
                label: monthName.format(new Date(`${c.month}-01T00:00:00Z`)),
                note: c.maturing ? t("maturing") : undefined,
              })),
            ],
            true,
          )}
          {data.sources.length > 0 && (
            <div className="border-t border-gray-200">
              {table(
                t("source"),
                data.sources.map((s) => ({
                  ...s,
                  key: s.source,
                  label:
                    s.source === UNKNOWN_SOURCE
                      ? t("unknown")
                      : s.source === OTHER_SOURCE
                        ? t("other")
                        : s.source,
                })),
                false,
              )}
            </div>
          )}
          <div className="space-y-1 border-t border-gray-100 px-4 py-3 text-xs text-gray-500">
            {data.totals.payingNotActivated > 0 && (
              <p>{t("outside", { count: data.totals.payingNotActivated })}</p>
            )}
            <p>
              {t("cohortHint", {
                date: new Intl.DateTimeFormat(locale, {
                  dateStyle: "medium",
                  timeZone: "Europe/Copenhagen",
                }).format(new Date(data.cutoff)),
                days: data.activationDays,
              })}
            </p>
            <p>{t("visitorsHint")}</p>
            <p>{t("sourceHint")}</p>
          </div>
        </>
      )}
    </section>
  );
}
