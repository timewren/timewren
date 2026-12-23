// src/app/dashboard/reports/page.tsx
"use client";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/dashboard-nav";
import { ModuleGuard } from "@/components/ModuleGuard";
import { ModuleDisabledState } from "@/components/ui";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingScreen } from "@/components/ui/LoadingScreen";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { useDebounce } from "@/hooks/useDebounce";
import { useReportPreview } from "@/hooks/useReportPreview";
import { isLocale } from "@/i18n/config";
import { isModuleDisabledError } from "@/lib/modules/forbidden-error";
import type { ReportTemplateConfig } from "@/lib/reports/config-schema";
import { toastError } from "@/lib/trpc/error-toast";
import { trpc } from "@/providers/trpc-provider";
import { ExportMenu } from "./_components/ExportMenu";
import { ReportCustomizePanel } from "./_components/ReportCustomizePanel";
import { ReportPreview } from "./_components/ReportPreview";
import { ReportStatsStrip } from "./_components/ReportStatsStrip";
import { ReportToolbar } from "./_components/ReportToolbar";
import { SaveTemplateDialog } from "./_components/SaveTemplateDialog";
import { ScheduleReportDialog } from "./_components/ScheduleReportDialog";
import { ShareLinkDialog } from "./_components/ShareLinkDialog";
import { TemplateBar } from "./_components/TemplateBar";

function ReportsPageContent() {
  const t = useTranslations("reports");
  const tf = useTranslations("common.actionFailed");
  const locale = useLocale();
  const { data: templates } = trpc.reportTemplates.list.useQuery();
  const defaultTpl = useMemo(
    () => templates?.find((t) => t.isDefault) ?? templates?.[0],
    [templates],
  );

  const [templateId, setTemplateId] = useState<string | null>(null);
  const [originalConfig, setOriginalConfig] =
    useState<ReportTemplateConfig | null>(null);
  const [config, setConfig] = useState<ReportTemplateConfig | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  const utils = trpc.useUtils();

  // Initialize from default template once loaded
  useEffect(() => {
    if (!config && defaultTpl) {
      const c = defaultTpl.config as ReportTemplateConfig;
      setTemplateId(defaultTpl.id);
      setOriginalConfig(c);
      setConfig(c);
    }
  }, [config, defaultTpl]);

  const hasTriedSeed = useRef(false);

  const ensureSeeded = trpc.reportTemplates.ensureSeeded.useMutation({
    onSuccess: () => utils.reportTemplates.list.invalidate(),
    onError: () => {
      toast.error(t("page.seedError"));
      hasTriedSeed.current = false;
    },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: ref-vagten (hasTriedSeed) er nok; ensureSeeded.mutate i deps giver uendelige gen-renders
  useEffect(() => {
    if (templates && templates.length === 0 && !hasTriedSeed.current) {
      hasTriedSeed.current = true;
      ensureSeeded.mutate();
    }
  }, [templates]);
  const update = trpc.reportTemplates.update.useMutation({
    onError: (error, variables) => {
      toastError(
        error,
        tf("templateSave"),
        () => update.mutate(variables),
        tf("templateSave"),
      );
    },
    onSuccess: () => {
      utils.reportTemplates.list.invalidate();
      if (config) setOriginalConfig(config);
    },
  });

  const isDirty =
    config !== null &&
    originalConfig !== null &&
    JSON.stringify(config) !== JSON.stringify(originalConfig);

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  // Shared report data query — used by both StatsStrip and Preview
  const debouncedConfig = useDebounce(config, 300);
  const isCustomIncomplete =
    config !== null &&
    config.filters.dateRange === "custom" &&
    (!config.filters.customStart || !config.filters.customEnd);
  const isDebouncedCustomIncomplete =
    debouncedConfig !== null &&
    debouncedConfig.filters.dateRange === "custom" &&
    (!debouncedConfig.filters.customStart ||
      !debouncedConfig.filters.customEnd);
  const {
    data: reportData,
    isLoading: reportLoading,
    isError: reportError,
    error: reportErrorDetail,
    refetch: refetchReport,
  } = useReportPreview(
    debouncedConfig && !isDebouncedCustomIncomplete
      ? {
          config: debouncedConfig,
          locale: isLocale(locale) ? locale : undefined,
        }
      : null,
    {
      staleTime: 10_000,
    },
  );

  if (!config || !originalConfig) {
    return <LoadingScreen message={t("page.loading")} />;
  }

  const patch = (p: Partial<ReportTemplateConfig>) =>
    setConfig({ ...config, ...p });

  return (
    <div className="space-y-5" data-tour="reports-page">
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        helpTopicId="reports"
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setShareOpen(true)}>
              {t("page.shareLink")}
            </Button>
            <ExportMenu config={config} templateId={templateId} />
            <MoreMenu
              label={t("page.moreActions")}
              items={[
                {
                  key: "schedule",
                  label: t("page.schedule"),
                  onSelect: () => setScheduleOpen(true),
                },
                {
                  key: "utilization",
                  label: t("page.utilization"),
                  href: "/dashboard/reports/team-utilization",
                },
                {
                  key: "team-profitability",
                  label: t("page.teamProfitability"),
                  href: "/dashboard/reports/team-profitability",
                },
                {
                  key: "real-rate",
                  label: t("page.realRate"),
                  href: "/dashboard/reports/profitability",
                },
                {
                  key: "coverage",
                  label: t("page.coverage"),
                  href: "/dashboard/reports/coverage",
                },
                {
                  key: "materials",
                  label: t("page.materials"),
                  href: "/dashboard/reports/materials",
                },
              ]}
            />
          </div>
        }
      />

      {/* Error state for report data */}
      {reportError &&
        (isModuleDisabledError(reportErrorDetail) ? (
          <ModuleDisabledState />
        ) : (
          <ErrorState
            compact
            title={t("page.loadError")}
            error={reportErrorDetail}
            onRetry={() => void refetchReport()}
          />
        ))}

      {/* Stats strip */}
      <ReportStatsStrip data={reportData} isLoading={reportLoading} />

      <TemplateBar
        activeTemplateId={templateId}
        activeConfig={config}
        isDirty={isDirty}
        onSelect={(id, c) => {
          setTemplateId(id);
          setOriginalConfig(c);
          setConfig(c);
        }}
        onSave={() => {
          if (templateId) update.mutate({ id: templateId, config });
        }}
        onSaveAs={() => setSaveOpen(true)}
        onNew={() => setSaveOpen(true)}
      />

      <ReportToolbar config={config} onChange={patch} />

      <div className="flex flex-col gap-5 lg:flex-row">
        <div className="flex-1 min-w-0">
          <ReportPreview
            config={config}
            data={reportData}
            isLoading={reportLoading}
            isCustomIncomplete={isCustomIncomplete}
          />
        </div>
        <ReportCustomizePanel config={config} onChange={patch} />
      </div>

      <ShareLinkDialog
        open={shareOpen}
        config={config}
        onClose={() => setShareOpen(false)}
      />

      <ScheduleReportDialog
        open={scheduleOpen}
        templateId={templateId}
        templateName={
          templates?.find((t) => t.id === templateId)?.name ?? undefined
        }
        onClose={() => setScheduleOpen(false)}
      />

      <SaveTemplateDialog
        open={saveOpen}
        config={config}
        onClose={() => setSaveOpen(false)}
        onSaved={(id) => {
          setTemplateId(id);
          setOriginalConfig(config);
        }}
      />
    </div>
  );
}

export default function ReportsPage() {
  return (
    <ModuleGuard module="reports">
      <ReportsPageContent />
    </ModuleGuard>
  );
}
