"use client";

import {
  AlertTriangle,
  ArrowRight,
  Beaker,
  CalendarX,
  CheckCircle2,
  Clock,
  FlaskConical,
  Users,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { useIncludeTestAccounts } from "@/components/admin/TestAccountFilter";
import { toIntlLocale } from "@/i18n/format-locale";
import { trpc } from "@/providers/trpc-provider";

type Tab = "trials" | "demos";

const tabs: {
  key: Tab;
  labelKey: "tabs.trials" | "tabs.demos";
  icon: React.ElementType;
}[] = [
  { key: "trials", labelKey: "tabs.trials", icon: Beaker },
  { key: "demos", labelKey: "tabs.demos", icon: FlaskConical },
];

function formatDate(
  date: Date | string | null | undefined,
  locale: string,
): string {
  if (!date) return "—";
  return new Date(date).toLocaleDateString(toIntlLocale(locale), {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatDateTime(
  date: Date | string | null | undefined,
  locale: string,
): string {
  if (!date) return "—";
  return new Date(date).toLocaleString(toIntlLocale(locale), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Stat({
  label,
  value,
  icon: Icon,
  color = "blue",
}: {
  label: string;
  value: number;
  icon: React.ElementType;
  color?: "blue" | "green" | "amber" | "red" | "gray";
}) {
  const colors = {
    blue: "bg-blue-50 text-blue-600",
    green: "bg-green-50 text-green-600",
    amber: "bg-amber-50 text-amber-600",
    red: "bg-red-50 text-red-600",
    gray: "bg-gray-100 text-gray-600",
  };
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs text-gray-500">{label}</p>
          <p className="mt-1 text-2xl font-semibold text-gray-900">{value}</p>
        </div>
        <div
          className={`flex h-9 w-9 items-center justify-center rounded-lg ${colors[color]}`}
        >
          <Icon className="h-4 w-4" />
        </div>
      </div>
    </div>
  );
}

function UrgencyBadge({
  urgency,
  daysUntilEnd,
}: {
  urgency: "expired" | "urgent" | "soon" | "ok";
  daysUntilEnd: number | null;
}) {
  const t = useTranslations("adminProspects");
  if (urgency === "expired") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
        <AlertTriangle className="h-3 w-3" />
        {t("urgency.expired")}
      </span>
    );
  }
  if (urgency === "urgent") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
        <Clock className="h-3 w-3" />
        {t("urgency.days", { days: String(daysUntilEnd) })}
      </span>
    );
  }
  if (urgency === "soon") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">
        <Clock className="h-3 w-3" />
        {t("urgency.days", { days: String(daysUntilEnd) })}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
      {daysUntilEnd !== null
        ? t("urgency.days", { days: String(daysUntilEnd) })
        : "—"}
    </span>
  );
}

function TrialsTab() {
  const t = useTranslations("adminProspects");
  const locale = useLocale();
  const includeTestAccounts = useIncludeTestAccounts();
  const { data, isLoading } = trpc.admin.prospects.listTrials.useQuery({
    includeTestAccounts,
  });

  if (isLoading) {
    return <div className="h-48 animate-pulse rounded-lg bg-gray-100" />;
  }
  if (!data) return null;

  const committed = data.trials.filter((trial) => trial.committed);
  const floating = data.trials.filter((trial) => !trial.committed);

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-5">
        <Stat
          label={t("stats.activeTrials")}
          value={data.total}
          icon={Beaker}
          color="blue"
        />
        <Stat
          label={t("stats.withSubscription")}
          value={data.committed}
          icon={CheckCircle2}
          color="green"
        />
        <Stat
          label={t("stats.withoutSubscription")}
          value={data.floating}
          icon={XCircle}
          color="amber"
        />
        <Stat
          label={t("stats.expiringSoon")}
          value={data.expiringSoon}
          icon={AlertTriangle}
          color="red"
        />
        <Stat
          label={t("stats.expiredNotConverted")}
          value={data.expiredCount}
          icon={CalendarX}
          color="gray"
        />
      </div>

      {/* Floating trials first — de er vigtigst at handle på */}
      {floating.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/30 shadow-sm">
          <div className="border-b border-amber-200 px-5 py-3">
            <div className="flex items-center gap-2">
              <XCircle className="h-4 w-4 text-amber-600" />
              <h2 className="text-sm font-semibold text-amber-900">
                {t("floating.heading", { count: floating.length })}
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-amber-800">
              {t("floating.description")}
            </p>
          </div>
          <div className="overflow-hidden">
            <table className="min-w-full divide-y divide-amber-100 text-sm">
              <thead className="bg-amber-100/50">
                <tr>
                  <th className="px-4 py-2 text-left text-xs font-medium text-amber-900">
                    {t("columns.user")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-amber-900">
                    {t("columns.plan")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-amber-900">
                    {t("columns.trialEnds")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-amber-900">
                    {t("columns.onboarding")}
                  </th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-100 bg-white">
                {floating.map((trial) => (
                  <tr key={trial.subId}>
                    <td className="whitespace-nowrap px-4 py-2">
                      <Link
                        href={`/admin/users/${trial.userId}`}
                        className="text-brand-600 hover:underline"
                      >
                        {trial.userName || trial.userEmail}
                      </Link>
                      {trial.userEmail && (
                        <div className="text-xs text-gray-500">
                          {trial.userEmail}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs font-medium text-gray-700">
                        {trial.billingCycle}
                      </span>
                      {trial.foundingTier && (
                        <span className="ml-1 rounded bg-purple-100 px-1.5 py-0.5 text-xs font-medium text-purple-700">
                          {trial.foundingTier}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <div className="flex items-center gap-2">
                        <span className="text-gray-700">
                          {formatDate(trial.trialEndsAt, locale)}
                        </span>
                        <UrgencyBadge
                          urgency={trial.urgency}
                          daysUntilEnd={trial.daysUntilEnd}
                        />
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      {trial.onboardingCompleted ? (
                        <span className="inline-flex items-center gap-1 text-xs text-green-700">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("onboardingDone")}
                        </span>
                      ) : (
                        <span className="text-xs text-gray-500">
                          {t("onboardingNotDone")}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-right">
                      <Link
                        href={`/admin/users/${trial.userId}`}
                        className="text-xs text-brand-600 hover:underline"
                      >
                        {t("details")}
                        <ArrowRight className="ml-0.5 inline h-3 w-3" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Committed trials — de har sagt ja til at betale */}
      {committed.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-5 py-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-green-600" />
              <h2 className="text-sm font-semibold text-gray-900">
                {t("committed.heading", { count: committed.length })}
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-gray-600">
              {t("committed.description")}
            </p>
          </div>
          <div className="overflow-hidden">
            <table className="min-w-full divide-y divide-gray-100 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.user")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.plan")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.trialEnds")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.aluntaSub")}
                  </th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {committed.map((trial) => (
                  <tr key={trial.subId}>
                    <td className="whitespace-nowrap px-4 py-2">
                      <Link
                        href={`/admin/users/${trial.userId}`}
                        className="text-brand-600 hover:underline"
                      >
                        {trial.userName || trial.userEmail}
                      </Link>
                      {trial.userEmail && (
                        <div className="text-xs text-gray-500">
                          {trial.userEmail}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs font-medium text-gray-700">
                        {trial.billingCycle}
                      </span>
                      {trial.discountPercent && trial.discountPercent > 0 && (
                        <span className="ml-1 rounded bg-green-100 px-1.5 py-0.5 text-xs font-medium text-green-700">
                          -{trial.discountPercent}%
                        </span>
                      )}
                      {trial.foundingTier && (
                        <span className="ml-1 rounded bg-purple-100 px-1.5 py-0.5 text-xs font-medium text-purple-700">
                          {trial.foundingTier}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <div className="flex items-center gap-2">
                        <span className="text-gray-700">
                          {formatDate(trial.trialEndsAt, locale)}
                        </span>
                        <UrgencyBadge
                          urgency={trial.urgency}
                          daysUntilEnd={trial.daysUntilEnd}
                        />
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-700">
                        {trial.aluntaSubscriptionId?.slice(0, 8)}…
                      </code>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-right">
                      <Link
                        href={`/admin/users/${trial.userId}`}
                        className="text-xs text-brand-600 hover:underline"
                      >
                        {t("details")}
                        <ArrowRight className="ml-0.5 inline h-3 w-3" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data.total === 0 && data.expiredCount === 0 && (
        <div className="rounded-lg border border-dashed border-gray-300 bg-white p-12 text-center">
          <Beaker className="mx-auto mb-3 h-10 w-10 text-gray-400" />
          <p className="text-sm text-gray-500">{t("noTrials")}</p>
        </div>
      )}

      {/* Expired trials — udløbet uden konvertering. Historisk data. */}
      {data.expiredTrials.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-5 py-3">
            <div className="flex items-center gap-2">
              <CalendarX className="h-4 w-4 text-gray-500" />
              <h2 className="text-sm font-semibold text-gray-900">
                {t("expired.heading", { count: data.expiredTrials.length })}
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-gray-600">
              {t("expired.description")}
            </p>
          </div>
          <div className="overflow-hidden">
            <table className="min-w-full divide-y divide-gray-100 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.user")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.plannedPlan")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.expiredAt")}
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                    {t("columns.onboarding")}
                  </th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.expiredTrials.map((trial) => {
                  const daysSinceExpiry = trial.trialEndsAt
                    ? Math.floor(
                        (Date.now() - new Date(trial.trialEndsAt).getTime()) /
                          (1000 * 60 * 60 * 24),
                      )
                    : null;
                  return (
                    <tr key={trial.subId} className="bg-gray-50/30">
                      <td className="whitespace-nowrap px-4 py-2">
                        <Link
                          href={`/admin/users/${trial.userId}`}
                          className="text-brand-600 hover:underline"
                        >
                          {trial.userName || trial.userEmail}
                        </Link>
                        {trial.userEmail && (
                          <div className="text-xs text-gray-500">
                            {trial.userEmail}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2">
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs font-medium text-gray-600">
                          {trial.billingCycle}
                        </span>
                        {trial.foundingTier && (
                          <span className="ml-1 rounded bg-purple-100 px-1.5 py-0.5 text-xs font-medium text-purple-700">
                            {trial.foundingTier}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-gray-500">
                        {formatDate(trial.trialEndsAt, locale)}
                        {daysSinceExpiry !== null && (
                          <span className="ml-1 text-gray-400">
                            {t("expired.daysSince", {
                              days: String(daysSinceExpiry),
                            })}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2">
                        {trial.onboardingCompleted ? (
                          <span className="inline-flex items-center gap-1 text-xs text-green-700">
                            <CheckCircle2 className="h-3 w-3" />
                            {t("onboardingDone")}
                          </span>
                        ) : (
                          <span className="text-xs text-gray-500">
                            {t("onboardingNotDone")}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-right">
                        <Link
                          href={`/admin/users/${trial.userId}`}
                          className="text-xs text-brand-600 hover:underline"
                        >
                          {t("details")}
                          <ArrowRight className="ml-0.5 inline h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function DemosTab() {
  const t = useTranslations("adminProspects");
  const locale = useLocale();
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.admin.prospects.listDemos.useQuery();
  const setDemo = trpc.admin.prospects.setUserDemo.useMutation({
    onSuccess: () => {
      void utils.admin.prospects.listDemos.invalidate();
      void utils.admin.prospects.listTrials.invalidate();
      toast.success(t("demos.updated"));
    },
    onError: (err) => toast.error(err.message),
  });

  if (isLoading) {
    return <div className="h-48 animate-pulse rounded-lg bg-gray-100" />;
  }
  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label={t("stats.demoUsers")}
          value={data.totalDemoUsers}
          icon={FlaskConical}
          color="gray"
        />
        <Stat
          label={t("stats.organizations")}
          value={data.groups.filter((g) => g.orgId !== "__orphan__").length}
          icon={Users}
          color="gray"
        />
        <Stat
          label={t("stats.orphaned")}
          value={
            data.groups.find((g) => g.orgId === "__orphan__")?.users.length ?? 0
          }
          icon={XCircle}
          color="gray"
        />
      </div>

      <div className="rounded-lg border border-brand-100 bg-brand-50/50 p-3 text-sm text-brand-900">
        <p>{t("demos.excludedNote")}</p>
      </div>

      {data.groups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-gray-300 bg-white p-12 text-center">
          <FlaskConical className="mx-auto mb-3 h-10 w-10 text-gray-400" />
          <p className="text-sm text-gray-500">{t("demos.empty")}</p>
        </div>
      ) : (
        data.groups.map((group) => (
          <div
            key={group.orgId}
            className="rounded-lg border border-gray-200 bg-white shadow-sm"
          >
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-gray-500" />
                <h2 className="text-sm font-semibold text-gray-900">
                  {group.orgName}
                </h2>
                <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
                  {t("demos.userCount", { count: group.users.length })}
                </span>
              </div>
            </div>
            <div className="overflow-hidden">
              <table className="min-w-full divide-y divide-gray-100 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                      {t("columns.user")}
                    </th>
                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                      {t("columns.role")}
                    </th>
                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                      {t("columns.created")}
                    </th>
                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">
                      {t("columns.lastSignIn")}
                    </th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {group.users.map((u) => (
                    <tr key={u.id}>
                      <td className="whitespace-nowrap px-4 py-2">
                        <Link
                          href={`/admin/users/${u.id}`}
                          className="text-brand-600 hover:underline"
                        >
                          {u.name || u.email}
                        </Link>
                        {u.email && (
                          <div className="text-xs text-gray-500">{u.email}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-gray-600">
                        {u.orgRole ?? "—"}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-gray-500">
                        {formatDate(u.createdAt, locale)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-gray-500">
                        {formatDateTime(u.lastSession, locale)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              confirm(
                                t("demos.confirmRemove", {
                                  name: String(u.name || u.email),
                                }),
                              )
                            ) {
                              setDemo.mutate({ userId: u.id, isDemo: false });
                            }
                          }}
                          disabled={setDemo.isPending}
                          className="rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                          {t("demos.remove")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export default function ProspectsPage() {
  const t = useTranslations("adminProspects");
  const [activeTab, setActiveTab] = useState<Tab>("trials");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">{t("title")}</h1>
        <p className="mt-1 text-sm text-gray-500">{t("subtitle")}</p>
      </div>

      <div className="border-b border-gray-200">
        <nav className="flex gap-4 overflow-x-auto">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-1 py-3 text-sm font-medium transition-colors ${
                  activeTab === tab.key
                    ? "border-brand-500 text-brand-600"
                    : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700"
                }`}
              >
                <Icon className="h-4 w-4" />
                {t(tab.labelKey)}
              </button>
            );
          })}
        </nav>
      </div>

      {activeTab === "trials" && <TrialsTab />}
      {activeTab === "demos" && <DemosTab />}
    </div>
  );
}
