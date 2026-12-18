"use client";

import { PauseCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { PAUSE_MONTHS, type PauseMonths } from "@/lib/billing/cancellation";
import { trpc } from "@/providers/trpc-provider";

/**
 * Tilbud om pause i 1-2 måneder i stedet for at opsige (#1292). Anmodningen
 * er manuel: et flag på abonnementet og en mail til administratoren, så
 * intet ændres hos betalingsudbyderen herfra.
 */
export function PauseOffer({
  organizationId,
  onRequested,
}: {
  organizationId: string | null;
  onRequested?: () => void;
}) {
  const t = useTranslations("settingsSubscription.pause");
  const request = trpc.subscription.requestPause.useMutation({
    onSuccess: (result) => {
      toast.success(result.alreadyRequested ? t("already") : t("requested"));
      onRequested?.();
    },
    onError: () => toast.error(t("failed")),
  });
  const label = (m: PauseMonths) => (m === 1 ? t("one") : t("two"));

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4">
      <div className="flex items-start gap-3">
        <PauseCircle
          className="h-5 w-5 shrink-0 text-gray-500 dark:text-gray-400 mt-0.5"
          aria-hidden
        />
        <div className="text-sm">
          <p className="font-medium text-gray-900 dark:text-white">
            {t("title")}
          </p>
          <p className="mt-1 text-gray-600 dark:text-gray-400">{t("body")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {PAUSE_MONTHS.map((months) => (
              <button
                key={months}
                type="button"
                onClick={() => request.mutate({ organizationId, months })}
                disabled={request.isPending}
                className="inline-flex items-center rounded-lg border border-gray-300 dark:border-gray-700 px-3 py-2 text-sm font-medium text-gray-800 dark:text-gray-200 transition-colors hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-60"
              >
                {request.isPending && request.variables?.months === months
                  ? t("sending")
                  : label(months)}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
