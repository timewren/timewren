"use client";

import {
  BookOpen,
  CreditCard,
  LineChart,
  Receipt,
  RefreshCw,
  Wallet,
  Webhook,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { RefreshIndicator } from "@/components/admin";
import { RevenueChart } from "@/components/admin/RevenueChart";
import { RevenueOverview } from "@/components/admin/RevenueOverview";
import { SubscriptionTable } from "@/components/admin/SubscriptionTable";
import {
  useAdminBrandFilter,
  useIncludeTestAccounts,
} from "@/components/admin/TestAccountFilter";
import { WebhookLogs } from "@/components/admin/WebhookLogs";
import { InlineSpinner } from "@/components/ui/LoadingScreen";
import { trpc } from "@/providers/trpc-provider";

type Tab =
  | "overblik"
  | "abonnementer"
  | "periodisering"
  | "prognoser"
  | "bogfoering"
  | "webhooks";

const tabs: {
  key: Tab;
  labelKey:
    | "tabs.overview"
    | "tabs.subscriptions"
    | "tabs.accrual"
    | "tabs.forecasts"
    | "tabs.bookkeeping"
    | "tabs.webhooks";
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { key: "overblik", labelKey: "tabs.overview", icon: Wallet },
  { key: "abonnementer", labelKey: "tabs.subscriptions", icon: CreditCard },
  { key: "periodisering", labelKey: "tabs.accrual", icon: Receipt },
  { key: "prognoser", labelKey: "tabs.forecasts", icon: LineChart },
  { key: "bogfoering", labelKey: "tabs.bookkeeping", icon: BookOpen },
  { key: "webhooks", labelKey: "tabs.webhooks", icon: Webhook },
];

export default function FinancePage() {
  const t = useTranslations("adminFinance");
  const includeTestAccounts = useIncludeTestAccounts();
  const brand = useAdminBrandFilter();
  const [activeTab, setActiveTab] = useState<Tab>("overblik");
  const utils = trpc.useUtils();

  const { data: overview, isLoading: loadingOverview } =
    trpc.admin.getFinanceOverview.useQuery(
      { includeTestAccounts, brand },
      {
        enabled: activeTab === "overblik",
      },
    );
  const { data: aluntaRevenue } = trpc.admin.getAluntaRevenue.useQuery(
    { includeTestAccounts, brand },
    { enabled: activeTab === "overblik" },
  );
  const { data: mrrHistory, isLoading: loadingMrrHistory } =
    trpc.admin.getMrrHistory.useQuery(
      { includeTestAccounts, brand, monthsBack: 12 },
      { enabled: activeTab === "overblik" },
    );

  const [isSyncing, setIsSyncing] = useState(false);
  const syncMutation = trpc.admin.syncFromAlunta.useMutation({
    onSuccess: (result) => {
      toast.success(
        t("sync.done", {
          synced: result.synced,
          created: result.created,
          skipped: result.skipped,
        }),
      );
      if (result.withoutOrganization.length > 0)
        toast.warning(
          t("sync.withoutOrganization", {
            list: result.withoutOrganization
              .map(({ id, reason }) => `${id} (${t(`sync.reason.${reason}`)})`)
              .join(", "),
          }),
          { duration: 60_000 },
        );
      if (result.errors.length > 0)
        toast.error(t("sync.errors", { count: result.errors.length }));
      handleRefresh();
    },
    onError: (err) => toast.error(t("sync.failed", { message: err.message })),
    onSettled: () => setIsSyncing(false),
  });

  const handleRefresh = () => {
    void utils.admin.getFinanceOverview.invalidate();
    void utils.admin.getMrrHistory.invalidate();
    void utils.admin.getSubscriptionBreakdown.invalidate();
    void utils.admin.getAccrualSchedule.invalidate();
    void utils.admin.getRevenueForecasts.invalidate();
    void utils.admin.getBookkeepingGuide.invalidate();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{t("title")}</h1>
          <p className="text-sm text-gray-500">{t("subtitle")}</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              setIsSyncing(true);
              syncMutation.mutate();
            }}
            disabled={isSyncing}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${isSyncing ? "animate-spin" : ""}`}
            />
            {isSyncing ? t("sync.syncing") : t("sync.button")}
          </button>
          <RefreshIndicator onRefresh={handleRefresh} />
        </div>
      </div>

      {/* Tab Navigation */}
      <div className="flex gap-1 rounded-lg bg-gray-100 p-1">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === tab.key
                ? "bg-white text-gray-900 shadow"
                : "text-gray-600 hover:text-gray-900"
            }`}
          >
            <tab.icon className="h-4 w-4" />
            {t(tab.labelKey)}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === "overblik" &&
        (loadingOverview ? (
          <div className="flex items-center justify-center py-12">
            <InlineSpinner className="h-8 w-8" />
          </div>
        ) : overview ? (
          <RevenueOverview
            overview={overview}
            aluntaRevenue={aluntaRevenue}
            mrrHistory={mrrHistory}
            loadingMrrHistory={loadingMrrHistory}
          />
        ) : null)}

      {activeTab === "abonnementer" && <SubscriptionTable />}
      {activeTab === "periodisering" && <RevenueChart type="accrual" />}
      {activeTab === "prognoser" && <RevenueChart type="forecasts" />}
      {activeTab === "bogfoering" && <RevenueChart type="bookkeeping" />}
      {activeTab === "webhooks" && <WebhookLogs />}
    </div>
  );
}
