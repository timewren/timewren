"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { formatTimeHuman } from "@/lib/format";

/** Hours without an hourly rate, before an invoice is made. */
export function MissingRateNotice({ hours }: { hours: number }) {
  const t = useTranslations("invoices.missingRate");
  if (!(hours > 0)) return null;
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {t("preview", { time: formatTimeHuman(hours) })}
    </p>
  );
}
