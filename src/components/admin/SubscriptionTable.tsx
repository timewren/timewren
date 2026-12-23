"use client";

import { AlertTriangle, Crown } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { AdminChart, AdminProgressBar } from "@/components/admin";
import {
  useAdminBrandFilter,
  useIncludeTestAccounts,
} from "@/components/admin/TestAccountFilter";
import { InlineSpinner } from "@/components/ui/LoadingScreen";
import { toIntlLocale } from "@/i18n/format-locale";
import { trpc } from "@/providers/trpc-provider";

function formatDkk(amount: number, locale: string): string {
  return amount.toLocaleString(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

export function SubscriptionTable() {
  const t = useTranslations("adminFinance");
  const locale = toIntlLocale(useLocale());
  const includeTestAccounts = useIncludeTestAccounts();
  const brand = useAdminBrandFilter();
  const { data: breakdown, isLoading } =
    trpc.admin.getSubscriptionBreakdown.useQuery({
      includeTestAccounts,
      brand,
    });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <InlineSpinner className="h-8 w-8" />
      </div>
    );
  }

  if (!breakdown) return null;

  return (
    <div className="space-y-6">
      {/* Status distribution */}
      <div>
        <h2 className="mb-3 text-lg font-semibold text-gray-900">
          {t("subscriptions.statusDistribution")}
        </h2>
        <div className="flex flex-wrap gap-2">
          {Object.entries(breakdown.breakdown).map(([cycle, statuses]) =>
            Object.entries(statuses).map(([status, cnt]) => {
              const colors: Record<string, string> = {
                active: "bg-green-100 text-green-800",
                trialing: "bg-blue-100 text-blue-800",
                canceled: "bg-red-100 text-red-800",
                past_due: "bg-amber-100 text-amber-800",
              };
              return (
                <span
                  key={`${cycle}-${status}`}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ${colors[status] || "bg-gray-100 text-gray-800"}`}
                >
                  {cycle === "yearly" ? t("yearly") : t("monthly")} · {status}{" "}
                  <span className="font-bold">{cnt}</span>
                </span>
              );
            }),
          )}
        </div>
      </div>

      {/* Billing cycle split */}
      <div>
        <h2 className="mb-3 text-lg font-semibold text-gray-900">
          {t("subscriptions.billingCycle")}
        </h2>
        <div className="space-y-2">
          {Object.entries(breakdown.breakdown).map(([cycle, statuses]) => {
            const total = Object.values(statuses).reduce((s, v) => s + v, 0);
            const allTotal = Object.values(breakdown.breakdown).reduce(
              (s, st) => s + Object.values(st).reduce((a, b) => a + b, 0),
              0,
            );
            return (
              <AdminProgressBar
                key={cycle}
                label={cycle === "yearly" ? t("yearly") : t("monthly")}
                value={total}
                max={allTotal}
                color={cycle === "yearly" ? "green" : "blue"}
              />
            );
          })}
        </div>
      </div>

      {/* Founding tier overview */}
      <div>
        <h2 className="mb-3 text-lg font-semibold text-gray-900">
          <Crown className="mb-0.5 mr-2 inline h-5 w-5 text-amber-500" />
          {t("subscriptions.foundingTiers")}
        </h2>
        <div className="space-y-3">
          {breakdown.foundingDetails.map((tier) => (
            <div
              key={tier.tierKey}
              className="rounded-lg border border-gray-200 bg-white p-4"
            >
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <span className="font-semibold text-gray-900">
                    {tier.label}
                  </span>
                  <span className="ml-2 text-sm text-gray-500">
                    {t("subscriptions.tierDiscount", {
                      percent: tier.discountPercent,
                    })}
                  </span>
                </div>
                <div className="text-right text-sm">
                  <span className="text-green-600">
                    +
                    {t("amountPerMonth", {
                      amount: formatDkk(tier.mrrContribution, locale),
                    })}
                  </span>
                  {tier.mrrLoss > 0 && (
                    <span className="ml-2 text-red-500">
                      -
                      {t("amountPerMonth", {
                        amount: formatDkk(tier.mrrLoss, locale),
                      })}
                    </span>
                  )}
                </div>
              </div>
              <AdminProgressBar
                label={t("subscriptions.slotsTaken")}
                value={tier.occupied}
                max={tier.maxSlots}
                color={
                  tier.occupied >= tier.maxSlots
                    ? "rose"
                    : tier.occupied >= tier.maxSlots * 0.8
                      ? "amber"
                      : "green"
                }
              />
            </div>
          ))}
        </div>
      </div>

      {/* Discount distribution */}
      {breakdown.discountDistribution.length > 0 && (
        <div>
          <h2 className="mb-3 text-lg font-semibold text-gray-900">
            {t("subscriptions.discountDistribution")}
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-200">
                  <th className="px-4 py-2 font-medium text-gray-500">
                    {t("subscriptions.discountColumn")}
                  </th>
                  <th className="px-4 py-2 font-medium text-gray-500">
                    {t("subscriptions.count")}
                  </th>
                  <th className="px-4 py-2 font-medium text-gray-500">
                    {t("subscriptions.mrrLoss")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {breakdown.discountDistribution.map((d) => (
                  <tr
                    key={d.discountPercent}
                    className="border-b border-gray-100"
                  >
                    <td className="px-4 py-2 text-gray-900">
                      {d.discountPercent}%
                    </td>
                    <td className="px-4 py-2 text-gray-900">{d.count}</td>
                    <td className="px-4 py-2 text-red-600">
                      {t("amountPerMonth", {
                        amount: formatDkk(d.mrrImpact, locale),
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pending cancellations */}
      {breakdown.pendingCancellations > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-600" />
            <h3 className="font-semibold text-amber-800">
              {t("subscriptions.upcomingChurn")}
            </h3>
          </div>
          <p className="mt-1 text-sm text-amber-700">
            {t("subscriptions.pendingCancellations", {
              count: breakdown.pendingCancellations,
            })}
          </p>
        </div>
      )}

      {/* Expiring trials */}
      <div>
        <h2 className="mb-3 text-lg font-semibold text-gray-900">
          {t("subscriptions.expiringTrials")}
        </h2>
        <AdminChart
          data={breakdown.expiringTrials}
          color="amber"
          height={180}
          emptyMessage={t("subscriptions.noExpiringTrials")}
        />
      </div>
    </div>
  );
}
