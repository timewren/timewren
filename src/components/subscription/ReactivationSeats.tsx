"use client";

import { useTranslations } from "next-intl";

interface SeatEnd {
  quantity: number;
  endsAt: Date | null;
}

interface SeatOutcome {
  continuing: SeatEnd | null;
  leftOut: SeatEnd[];
}

/**
 * Hvad opslaget af pladser må bruges til ved genaktivering (#1683). Ældre data
 * tæller ikke, mens opslaget prøves igen, for de kan være fra før opsigelsen.
 * Fejler det, eller er kunden offline, kan planen stadig genaktiveres alene.
 */
export function reactivationSeatState(query: {
  data: { onReactivate: SeatOutcome } | null | undefined;
  isFetching: boolean;
  isError: boolean;
  isPaused: boolean;
}) {
  const isLoading = query.isFetching;
  const isError = !isLoading && (query.isError || query.isPaused);
  const seats = isLoading || isError ? null : query.data?.onReactivate;
  return { isLoading, isError, seats, includeSeats: !!seats?.continuing };
}

interface ReactivationSeatsProps {
  seats: SeatOutcome | null | undefined;
  isLoading: boolean;
  isError: boolean;
  formatDate: (date: Date) => string;
}

/**
 * Hvad der sker med de ekstra pladser, før kunden genaktiverer planen (#1683).
 * Kan det ikke læses, følger de ikke med.
 */
export function ReactivationSeats({
  seats,
  isLoading,
  isError,
  formatDate,
}: ReactivationSeatsProps) {
  const t = useTranslations("settingsSubscription.seatAddOns");
  const lines: string[] = [];
  if (isLoading) lines.push(t("reactivateLoading"));
  else if (isError) lines.push(t("reactivateUnknown"));
  else if (seats) {
    const { continuing, leftOut } = seats;
    if (continuing?.endsAt) {
      lines.push(
        t("reactivateContinues", {
          count: continuing.quantity,
          date: formatDate(continuing.endsAt),
        }),
      );
    }
    for (const s of leftOut) {
      lines.push(
        s.endsAt
          ? t("reactivateLeftOut", {
              count: s.quantity,
              date: formatDate(s.endsAt),
            })
          : t("reactivateLeftOutNoDate", { count: s.quantity }),
      );
    }
  }
  if (lines.length === 0) return null;
  return (
    <div
      role="status"
      className="mt-1 space-y-1 text-sm text-yellow-700 dark:text-yellow-400"
    >
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: listen er uden id'er og skifter ikke rækkefølge
        <p key={i}>{line}</p>
      ))}
    </div>
  );
}
