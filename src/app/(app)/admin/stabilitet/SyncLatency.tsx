"use client";

import { useLocale, useTranslations } from "next-intl";
import { InlineSpinner } from "@/components/ui/LoadingScreen";
import { toIntlLocale } from "@/i18n/format-locale";
import { trpc } from "@/providers/trpc-provider";

/**
 * Synk-latens (docs/sync.md, "Måling"): fra en timer startes på én enhed,
 * til en anden enhedstype første gang læser den. Kun serverens tider.
 */
export function SyncLatency() {
  const t = useTranslations("adminMonitoring.syncLatency");
  const intlLocale = toIntlLocale(useLocale());
  const num = (n: number) =>
    n.toLocaleString(intlLocale, { maximumFractionDigits: 1 });
  /** Sekunder med én decimal under et minut, ellers minutter */
  const fmtLatency = (ms: number | null) => {
    if (ms === null) return "–";
    return ms < 60_000
      ? t("seconds", { value: num(ms / 1000) })
      : t("minutes", { value: num(ms / 60_000) });
  };
  /** Enhedstypens navn fra sprogkataloget; ukendte kilder vises rå */
  const kind = (k: string) => (t.has(`kinds.${k}`) ? t(`kinds.${k}`) : k);
  const { data, isLoading, error } = trpc.admin.stability.syncLatency.useQuery(
    undefined,
    {
      refetchInterval: 5 * 60_000,
    },
  );
  return (
    <section
      aria-labelledby="sync-latency-heading"
      className="rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-gray-900"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id="sync-latency-heading"
          className="text-sm font-semibold text-gray-900 dark:text-white"
        >
          {t("heading")}
        </h2>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {t("subheading")}
        </p>
      </div>
      {isLoading ? (
        <div className="py-3">
          <InlineSpinner />
        </div>
      ) : error ? (
        <p className="py-3 text-sm text-red-600">
          {t("error", { message: error.message })}
        </p>
      ) : !data || data.count === 0 ? (
        <p className="py-3 text-sm text-gray-500 dark:text-gray-400">
          {t("empty")}
        </p>
      ) : (
        <>
          <p className="mt-2 text-xs tabular-nums text-gray-500 dark:text-gray-400">
            <span className="text-base font-semibold text-gray-900 dark:text-white">
              {fmtLatency(data.p50Ms)}
            </span>{" "}
            {t("median")} · {t("p90", { value: fmtLatency(data.p90Ms) })} ·{" "}
            {t("count", { count: data.count })}
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-500 dark:text-gray-400">
                  <th className="py-1 pr-3 font-medium">{t("startedOn")}</th>
                  <th className="py-1 pr-3 font-medium">{t("seenOn")}</th>
                  <th className="py-1 pr-3 text-right font-medium">
                    {t("medianColumn")}
                  </th>
                  <th className="py-1 pr-3 text-right font-medium">
                    {t("p90Column")}
                  </th>
                  <th className="py-1 text-right font-medium">
                    {t("countColumn")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {data.byPath.map((p) => (
                  <tr key={`${p.startSource}|${p.seenSource}`}>
                    <td className="py-1 pr-3 text-gray-800 dark:text-gray-200">
                      {kind(p.startSource)}
                    </td>
                    <td className="py-1 pr-3 text-gray-800 dark:text-gray-200">
                      {kind(p.seenSource)}
                    </td>
                    <td className="py-1 pr-3 text-right tabular-nums text-gray-700 dark:text-gray-300">
                      {fmtLatency(p.p50Ms)}
                    </td>
                    <td className="py-1 pr-3 text-right tabular-nums text-gray-700 dark:text-gray-300">
                      {fmtLatency(p.p90Ms)}
                    </td>
                    <td className="py-1 text-right tabular-nums text-gray-700 dark:text-gray-300">
                      {p.count.toLocaleString(intlLocale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
