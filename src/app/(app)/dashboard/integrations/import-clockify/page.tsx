"use client";

import { useTranslations } from "next-intl";
import {
  ImportPage,
  type TimeImportResult,
} from "@/components/import/ImportPage";
import type { DateFormat } from "@/lib/import-parsers/date-parser";
import { trpc } from "@/providers/trpc-provider";

export default function ImportClockifyPage() {
  const t = useTranslations("integrations.clockify");
  const importMutation = trpc.integrations.importClockify.useMutation();
  const previewMutation = trpc.integrations.previewImportClients.useMutation();

  const handleImport = async (
    content: string,
    dateFormat?: DateFormat,
    _billingFilter?: unknown,
    markAllAsBilled?: boolean,
    newClients?: string[],
  ): Promise<TimeImportResult> => {
    const result = await importMutation.mutateAsync({
      csvContent: content,
      dateFormat,
      markAllAsBilled: markAllAsBilled ?? false,
      newClients,
    });
    return { type: "time", ...result };
  };

  const handlePreview = (csvContent: string, dateFormat?: DateFormat) =>
    previewMutation.mutateAsync({
      source: "clockify",
      csvContent,
      dateFormat,
    });

  return (
    <ImportPage
      title={t("title")}
      description={t("description")}
      instructions={{
        title: t("instructionsTitle"),
        steps: [t("step1"), t("step2"), t("step3"), t("step4"), t("step5")],
      }}
      fileAccept=".csv"
      fileLabel={t("fileLabel")}
      importType="time"
      onImport={handleImport}
      onPreview={handlePreview}
      showDateFormatPicker
      showMarkAllAsBilled
      importSource="clockify"
    />
  );
}
