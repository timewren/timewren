"use client";

import { Download } from "lucide-react";
import Link from "next/link";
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
import { useProjectTerm } from "@/hooks/useProjectTerm";
import { trpc } from "@/providers/trpc-provider";

function monthStart(dateStr: string) {
  return `${dateStr.slice(0, 7)}-01`;
}

/**
 * Materialer og udlæg på tværs af sager for en periode: kost, salg,
 * dækningsbidrag og købsmoms pr. sag, hver linje, og CSV til bogholderen.
 * Ejere og admins ser alle; medarbejdere ser deres egne.
 */
export default function MaterialsReportPage() {
  const t = useTranslations("jobs");
  const { term } = useProjectTerm();
  const locale = useLocale();
  const id = useId();
  const today = todayStr();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.jobs.expenses.report.useQuery(
    { from, to },
    { enabled: from <= to },
  );
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      const file = await utils.jobs.expenses.exportCsv.fetch({ from, to });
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

  const money = (n: number) => formatMoney(locale, n);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader
        title={t("materialsReport.title")}
        description={t("materialsReport.description", { term })}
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
          disabled={!data || data.lines.length === 0}
          onClick={download}
        >
          {t("mileage.exportCsv")}
        </Button>
      </div>

      <section
        aria-labelledby={`${id}-projects`}
        className="overflow-x-auto rounded-xl border border-gray-200/80 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
      >
        <h2
          id={`${id}-projects`}
          className="mb-3 text-sm font-semibold text-gray-900 dark:text-white"
        >
          {t("materialsReport.perJob", { term })}
        </h2>
        {isLoading ? (
          <p className="text-sm text-gray-500">{t("common.loading")}</p>
        ) : data && data.projects.length > 0 ? (
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                <th scope="col" className="py-1 font-medium">
                  {term === "job"
                    ? t("materialsReport.jobHeader")
                    : t("materialsReport.projectHeader")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("materialsReport.cost")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("materialsReport.sale")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("materialsReport.margin")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("materialsReport.inputVat")}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t("materialsReport.uninvoiced")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {data.projects.map((p) => (
                <tr key={p.projectId}>
                  <td className="py-2">
                    <Link
                      href={`/dashboard/projects/${p.projectId}`}
                      className="text-gray-900 hover:underline dark:text-white"
                    >
                      {p.projectName}
                    </Link>
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {money(p.cost)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {money(p.sale)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {money(p.margin)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {money(p.inputVat)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {money(p.uninvoicedSale)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold text-gray-900 dark:text-white">
                <td className="pt-2">{t("mileage.totalLabel")}</td>
                <td className="pt-2 text-right tabular-nums">
                  {money(data.totals.cost)}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {money(data.totals.sale)}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {money(data.totals.margin)}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {money(data.totals.inputVat)}
                </td>
                <td className="pt-2 text-right tabular-nums">
                  {money(data.totals.uninvoicedSale)}
                </td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {t("materialsReport.empty")}
          </p>
        )}
      </section>

      {data && data.lines.length > 0 && (
        <section
          aria-labelledby={`${id}-lines`}
          className="rounded-xl border border-gray-200/80 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
        >
          <h2
            id={`${id}-lines`}
            className="mb-3 text-sm font-semibold text-gray-900 dark:text-white"
          >
            {t("materialsReport.lines")}
          </h2>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {data.lines.map((line) => (
              <li key={line.id} className="flex justify-between gap-3 py-2">
                <span className="min-w-0 text-sm text-gray-900 dark:text-white">
                  {line.description}
                  <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                    {formatDate(locale, line.date)}, {line.projectName}
                    {line.userName ? `, ${line.userName}` : ""},{" "}
                    {formatNumber(locale, line.quantity)}
                    {line.invoiced ? `, ${t("common.invoiced")}` : ""}
                    {!line.billable ? `, ${t("common.notBillable")}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-right text-sm tabular-nums">
                  {money(line.sale)}
                  <span className="block text-xs text-gray-500">
                    {t("materialsReport.costShort", { cost: money(line.cost) })}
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
