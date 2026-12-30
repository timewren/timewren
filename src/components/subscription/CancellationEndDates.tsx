"use client";

import { useTranslations } from "next-intl";
import { FREE_MAX_SEATS } from "@/lib/billing/plan-caps";

interface CancellationEndDatesProps {
  /** Den seneste faktura er ikke betalt: planen løber ikke til en slutdato. */
  unpaid: boolean;
  preview:
    | {
        planEndsAt: Date | null;
        seats: {
          quantity: number;
          endsAt: Date | null;
          usableAfterPlan: boolean;
        }[];
      }
    | null
    | undefined;
  isPending: boolean;
  isError: boolean;
  formatDate: (date: Date) => string;
}

const datesOf = (lines: { date: string | null }[]) => [
  ...new Set(lines.flatMap((l) => l.date ?? [])),
];

/**
 * Hvad der slutter hvornår, før kunden bekræfter opsigelsen (#1683). Planen og
 * de ekstra pladser er hver sit abonnement og kan være betalt til hver sin
 * dato. Kan datoerne ikke hentes, kan kunden stadig sige op.
 */
export function CancellationEndDates({
  unpaid,
  preview,
  isPending,
  isError,
  formatDate,
}: CancellationEndDatesProps) {
  const t = useTranslations("settingsSubscription.seatAddOns");

  if (isPending) {
    return (
      <p className="text-sm text-gray-600 dark:text-gray-400" role="status">
        {t("loading")}
      </p>
    );
  }
  if (isError) {
    return (
      <p className="text-sm text-gray-600 dark:text-gray-400" role="status">
        {unpaid ? t("stopsOnConfirm") : t("loadFailed")}
      </p>
    );
  }
  if (!preview) return null;

  const { planEndsAt, seats } = preview;
  const planDate = planEndsAt ? formatDate(planEndsAt) : null;
  const seatLines = seats.map((seat) => ({
    ...seat,
    date: seat.endsAt ? formatDate(seat.endsAt) : null,
  }));
  const afterPlan = seatLines.filter(
    (s) =>
      s.endsAt && planEndsAt && s.endsAt > planEndsAt && s.date !== planDate,
  );
  const beforePlan = seatLines.some(
    (s) =>
      s.endsAt && planEndsAt && s.endsAt < planEndsAt && s.date !== planDate,
  );

  return (
    <div className="space-y-2 text-sm text-gray-700 dark:text-gray-300">
      {(!unpaid || seatLines.length > 0) && (
        <ul className="list-disc space-y-1 pl-5">
          {!unpaid && (
            <li>
              {planDate
                ? t("planLine", { date: planDate })
                : t("planLineNoDate")}
            </li>
          )}
          {seatLines.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: listen er uden id'er og skifter ikke rækkefølge
            <li key={i}>
              {s.date
                ? t("seatsPaid", { count: s.quantity, date: s.date })
                : t("seatsPaidNoDate", { count: s.quantity })}
            </li>
          ))}
        </ul>
      )}
      <p>{t("stopsOnConfirm")}</p>
      {/* Ubetalt begynder Gratis nu, så også pladser, der slutter før planen. */}
      {datesOf(
        (unpaid ? seatLines : afterPlan).filter((s) => s.usableAfterPlan),
      ).map((date) => (
        <p key={date}>
          {unpaid
            ? t("seatsOnFree", { date })
            : t("seatsAfterPlan", { date, free: FREE_MAX_SEATS })}
        </p>
      ))}
      {/* Er retten ikke sikker, loves kun brug, så længe planen løber. */}
      {!unpaid &&
        planDate &&
        datesOf(afterPlan.filter((s) => !s.usableAfterPlan)).map((date) => (
          <p key={date}>{t("seatsUntilPlan", { date, lastDay: planDate })}</p>
        ))}
      {!unpaid && beforePlan && <p>{t("membersKept")}</p>}
      {!unpaid && seatLines.length > 0 && <p>{t("undo")}</p>}
    </div>
  );
}
