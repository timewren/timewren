"use client";

import { useTranslations } from "next-intl";
import {
  ImportPage,
  type TaskImportResult,
} from "@/components/import/ImportPage";
import { trpc } from "@/providers/trpc-provider";

export default function ImportTrelloPage() {
  const t = useTranslations("integrations.trello");
  const importMutation = trpc.integrations.importTrello.useMutation();
  const previewMutation = trpc.integrations.previewImportTasks.useMutation();

  const handleImport = async (content: string): Promise<TaskImportResult> => {
    const result = await importMutation.mutateAsync({
      jsonContent: content,
    });
    return { type: "tasks", ...result };
  };

  const handlePreview = (content: string) =>
    previewMutation.mutateAsync({ source: "trello", content });

  return (
    <ImportPage
      title={t("title")}
      description={t("description")}
      instructions={{
        title: t("instructionsTitle"),
        steps: [t("step1"), t("step2"), t("step3"), t("step4")],
      }}
      fileAccept=".json"
      fileLabel={t("fileLabel")}
      importType="tasks"
      onImport={handleImport}
      onPreview={handlePreview}
      extraWarnings={[t("warning1"), t("warning2")]}
      importSource="trello"
    />
  );
}
