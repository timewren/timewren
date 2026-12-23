"use client";

import {
  AlertTriangle,
  Banknote,
  Percent,
  Receipt,
  TrendingUp,
  Users,
} from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { AdminChart, AdminStatCard } from "@/components/admin";
import { toIntlLocale } from "@/i18n/format-locale";

function formatDkk(amount: number, locale: string): string {
  return amount.toLocaleString(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

interface RevenueOverviewProps {
  overview: {
    mrrActual: number;
    mrrByCurrency?: { DKK: number; EUR: number };
    dkkPerEur?: number;
    arr: number;
    counts: { active: number; trialing: number };
    churnRate: number;
    potentialMrr: number;
    conversionRate: number;
    arpu: number;
    discountLoss: number;
    mrrFullPrice: number;
    avgDiscount: number;
    trialConversions: Array<{
      trialEndsAt: string;
      billingCycle: string;
      discountPercent: number;
    }>;
  };
  aluntaRevenue:
    | {
        totalRevenue: number;
        upcomingRevenue: number;
        transactionCount: number;
      }
    | null
    | undefined;
  mrrHistory:
    | Array<{
        month: string;
        mrr: number;
        potentialMrr: number;
        subscribers: number;
        trialingSubs: number;
      }>
    | null
    | undefined;
  loadingMrrHistory: boolean;
}

export function RevenueOverview({
  overview,
  aluntaRevenue,
  mrrHistory,
  loadingMrrHistory,
}: RevenueOverviewProps) {
  const t = useTranslations("adminShell.growthWidget");
  const format = useFormatter();
  const tf = useTranslations("adminFinance");
  const locale = toIntlLocale(useLocale());
  const byCurrency = overview.mrrByCurrency;
  return (
    <div className="space-y-6">
      {/* Primary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <AdminStatCard
          label={tf("overview.mrrActual")}
          value={tf("amount", {
            amount: formatDkk(overview.mrrActual, locale),
          })}
          icon={Banknote}
          color="green"
        />
        <AdminStatCard
          label={tf("arr")}
          value={tf("amount", { amount: formatDkk(overview.arr, locale) })}
          icon={TrendingUp}
          color="blue"
        />
        <AdminStatCard
          label={tf("overview.activeSubscribers")}
          value={overview.counts.active}
          icon={Users}
          color="purple"
        />
        <AdminStatCard
          label={tf("overview.churnRate")}
          value={`${overview.churnRate}%`}
          icon={AlertTriangle}
          color={overview.churnRate > 5 ? "rose" : "green"}
        />
      </div>

      {/* TimeTrack bills in DKK, TimeWren Cloud in EUR (#1381) */}
      {byCurrency && overview.dkkPerEur && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t("mrrByCurrency", {
            dkk: format.number(byCurrency.DKK, {
              style: "currency",
              currency: "DKK",
            }),
            eur: format.number(byCurrency.EUR, {
              style: "currency",
              currency: "EUR",
            }),
            rate: format.number(overview.dkkPerEur, {
              maximumFractionDigits: 5,
            }),
          })}
        </p>
      )}

      {/* Secondary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <AdminStatCard
          label={tf("overview.potentialMrr")}
          value={`+${tf("amount", {
            amount: formatDkk(overview.potentialMrr, locale),
          })}`}
          icon={TrendingUp}
          color="amber"
        />
        <AdminStatCard
          label={tf("overview.trialing")}
          value={overview.counts.trialing}
          icon={Users}
          color="amber"
        />
        <AdminStatCard
          label={tf("overview.conversionRate")}
          value={`${overview.conversionRate}%`}
          icon={TrendingUp}
          color="green"
        />
        <AdminStatCard
          label={tf("overview.arpu")}
          value={tf("amountPerMonth", {
            amount: formatDkk(overview.arpu, locale),
          })}
          icon={Banknote}
          color="blue"
        />
      </div>

      {/* Alunta actual revenue */}
      {aluntaRevenue && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <AdminStatCard
            label={tf("overview.invoicedRevenue")}
            value={tf("amount", {
              amount: formatDkk(aluntaRevenue.totalRevenue, locale),
            })}
            icon={Receipt}
            color="green"
          />
          <AdminStatCard
            label={tf("overview.upcoming")}
            value={tf("amount", {
              amount: formatDkk(aluntaRevenue.upcomingRevenue, locale),
            })}
            icon={TrendingUp}
            color="amber"
          />
          <AdminStatCard
            label={tf("overview.transactions")}
            value={aluntaRevenue.transactionCount}
            icon={Banknote}
            color="blue"
          />
        </div>
      )}

      {/* Trial conversion timeline */}
      {overview.trialConversions.length > 0 && (
        <div className="rounded-lg border border-brand-200 bg-brand-50 p-5">
          <h3 className="mb-3 font-semibold text-brand-800">
            {tf("overview.upcomingTrialEnds")}
          </h3>
          <div className="flex flex-wrap gap-2">
            {overview.trialConversions.map((trial, i) => {
              const date = new Date(trial.trialEndsAt);
              const daysLeft = Math.max(
                0,
                Math.ceil(
                  (date.getTime() - Date.now()) / (1000 * 60 * 60 * 24),
                ),
              );
              const base = trial.billingCycle === "yearly" ? 990 / 12 : 99;
              const mrr = base * (1 - trial.discountPercent / 100);
              return (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: statisk liste, der ikke omsorteres eller har egen tilstand; indekset er identiteten
                  key={`trial-${trial.trialEndsAt}-${i}`}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ${
                    daysLeft <= 3
                      ? "bg-red-100 text-red-800"
                      : daysLeft <= 7
                        ? "bg-amber-100 text-amber-800"
                        : "bg-brand-100 text-brand-800"
                  }`}
                >
                  {tf("overview.trialPill", {
                    when:
                      daysLeft === 0
                        ? tf("overview.today")
                        : tf("overview.daysShort", { days: daysLeft }),
                    amount: formatDkk(Math.round(mrr), locale),
                    cycle: trial.billingCycle === "yearly" ? "yearly" : "other",
                    hasDiscount: trial.discountPercent > 0 ? "yes" : "no",
                    percent: trial.discountPercent,
                  })}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Discount impact card */}
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-5">
        <div className="flex items-center gap-3">
          <div className="rounded-full bg-amber-100 p-3">
            <Percent className="h-6 w-6 text-amber-600" />
          </div>
          <div className="flex-1">
            <h3 className="font-semibold text-amber-800">
              {tf("overview.discountImpact")}
            </h3>
            <p className="text-sm text-amber-700">
              {tf.rich("overview.discountSummary", {
                loss: formatDkk(overview.discountLoss, locale),
                full: formatDkk(overview.mrrFullPrice, locale),
                avg: overview.avgDiscount,
                b: (chunks) => <span className="font-bold">{chunks}</span>,
              })}
            </p>
          </div>
        </div>
      </div>

      {/* MRR History charts */}
      {mrrHistory && mrrHistory.length > 0 && (
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-gray-900">
            {tf("overview.mrrTrend")}
          </h2>
          <AdminChart
            data={mrrHistory.map((m) => ({
              label: m.month.slice(5),
              value: m.mrr,
              secondaryValue:
                m.potentialMrr > m.mrr ? m.potentialMrr : undefined,
              displayValue: tf("amount", { amount: formatDkk(m.mrr, locale) }),
              secondaryDisplayValue:
                m.potentialMrr > m.mrr
                  ? tf("amount", {
                      amount: formatDkk(m.potentialMrr - m.mrr, locale),
                    })
                  : undefined,
            }))}
            color="green"
            secondaryColor="amber"
            legend={{
              primary: tf("overview.legendActualMrr"),
              secondary: tf("overview.potentialMrr"),
            }}
            isLoading={loadingMrrHistory}
          />

          <h2 className="text-lg font-semibold text-gray-900">
            {tf("overview.subscriberCount")}
          </h2>
          <AdminChart
            data={mrrHistory.map((m) => ({
              label: m.month.slice(5),
              value: m.subscribers,
              secondaryValue:
                m.trialingSubs > 0 ? m.subscribers + m.trialingSubs : undefined,
              secondaryDisplayValue:
                m.trialingSubs > 0
                  ? tf("overview.trials", { count: m.trialingSubs })
                  : undefined,
            }))}
            color="blue"
            secondaryColor="amber"
            legend={{
              primary: tf("overview.activeSubscribers"),
              secondary: tf("overview.legendConvertingTrials"),
            }}
            isLoading={loadingMrrHistory}
          />
        </div>
      )}
    </div>
  );
}
