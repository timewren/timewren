"use client";

/** Vises, når den gemte model er lukket, og en anden kaldes i stedet. */
import { useTranslations } from "next-intl";
import { modelReplacement } from "@/lib/ai/model-replacements";

export function ModelReplacementNote({
  provider,
  baseUrl,
  model,
}: {
  provider: string;
  baseUrl: string;
  model: string;
}) {
  const t = useTranslations("settingsAi");
  const replacement = modelReplacement(provider, baseUrl.trim(), model.trim());
  if (!replacement) return null;
  return (
    <p
      role="status"
      className="mt-1 text-xs text-amber-800 dark:text-amber-200"
    >
      {t("modelReplaced", { model: model.trim(), replacement })}
    </p>
  );
}
