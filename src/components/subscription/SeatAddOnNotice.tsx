"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";

interface SeatAddOnNoticeProps {
  /** Planen er opsagt eller slut. */
  planEnds: boolean;
  status: {
    renewing: number;
    ending: { quantity: number; endsAt: Date | null; paid: number | null }[];
    resumable: number;
  };
  isPending: boolean;
  onStop: () => void;
  onResume: () => void;
  formatDate: (date: Date) => string;
}

/**
 * Vises, når de ekstra pladser ikke følger planen (#1683): de fornyes bag en
 * opsagt plan, eller de er opsagt. En plan må aldrig se helt opsagt ud, mens
 * pladserne stadig bliver opkrævet.
 */
export function SeatAddOnNotice({
  planEnds,
  status,
  isPending,
  onStop,
  onResume,
  formatDate,
}: SeatAddOnNoticeProps) {
  const t = useTranslations("settingsSubscription.seatAddOns");
  const stillRenewing = planEnds && status.renewing > 0;
  if (!stillRenewing && status.ending.length === 0) return null;

  // Bag en opsagt plan står pladsernes skæbne ved planens egen knap.
  const canKeep = !planEnds && status.resumable > 0;
  const mustBuyAgain =
    !planEnds && status.resumable === 0 && status.renewing === 0;

  return (
    <div className="rounded-lg border border-yellow-200 dark:border-yellow-800 bg-yellow-50 dark:bg-yellow-900/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <AlertTriangle
            className="h-5 w-5 shrink-0 text-yellow-600 dark:text-yellow-400"
            aria-hidden
          />
          <div className="space-y-1 text-sm text-yellow-800 dark:text-yellow-300">
            <p className="font-medium text-yellow-900 dark:text-yellow-200">
              {stillRenewing
                ? t("renewingTitle", { count: status.renewing })
                : t("endingTitle")}
            </p>
            {stillRenewing && <p>{t("renewingBody")}</p>}
            {status.ending.map((s, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: listen er uden id'er og skifter ikke rækkefølge
              <p key={i}>
                {s.endsAt
                  ? t(s.paid === s.quantity ? "seatsLine" : "seatsRunning", {
                      count: s.quantity,
                      date: formatDate(s.endsAt),
                    })
                  : t("seatsLineNoDate", { count: s.quantity })}
                {/* Siden må ikke love mere end dialogen og den gemte ret. */}
                {s.endsAt && s.paid === null && <> {t("seatsPaidUnclear")}</>}
                {s.paid !== null && s.paid < s.quantity && (
                  <> {t("seatsPartlyPaid", { paid: s.paid })}</>
                )}
              </p>
            ))}
            {canKeep && <p>{t("keepHint")}</p>}
            {mustBuyAgain && <p>{t("buyAgainHint")}</p>}
          </div>
        </div>
        {(stillRenewing || canKeep) && (
          <button
            type="button"
            onClick={stillRenewing ? onStop : onResume}
            disabled={isPending}
            className="shrink-0 rounded-lg bg-yellow-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-yellow-800 disabled:opacity-50"
          >
            {isPending ? t("working") : stillRenewing ? t("stop") : t("keep")}
          </button>
        )}
      </div>
    </div>
  );
}
