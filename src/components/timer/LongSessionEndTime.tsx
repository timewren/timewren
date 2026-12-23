import { AlertCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toIntlLocale } from "@/i18n/format-locale";
import { toLocalDateStr } from "@/lib/format";
import { canSaveLongSession } from "@/lib/timer/long-session";

export interface LongSession {
  startTime: Date;
  /** When the timer was stopped: the latest possible end */
  endTime: Date;
  onEndTimeChange: (endTime: Date) => void;
}

const toInput = (d: Date) =>
  `${toLocalDateStr(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** Shown in the save dialog when a timer has run so long it may be forgotten. */
export function LongSessionEndTime({
  session,
  hours,
}: {
  session: LongSession;
  hours: number;
}) {
  const t = useTranslations("timer");
  const locale = useLocale();
  const id = useId();
  const [value, setValue] = useState(() => toInput(session.endTime));
  const blocked = !canSaveLongSession(hours * 3600);

  return (
    <div className="rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/20 p-4">
      <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {t("save.longSession.startedAt", {
          time: session.startTime.toLocaleString(toIntlLocale(locale), {
            weekday: "long",
            day: "numeric",
            month: "long",
            hour: "2-digit",
            minute: "2-digit",
          }),
        })}
      </p>
      <label
        htmlFor={id}
        className="mt-3 block text-sm font-medium text-gray-900 dark:text-white"
      >
        {t("save.longSession.endTime")}
      </label>
      <input
        id={id}
        type="datetime-local"
        value={value}
        min={toInput(session.startTime)}
        max={toInput(session.endTime)}
        aria-invalid={blocked}
        aria-describedby={`${id}-help`}
        onChange={(e) => {
          setValue(e.target.value);
          // The field has whole minutes; an untouched end keeps its seconds
          session.onEndTimeChange(
            e.target.value === toInput(session.endTime)
              ? session.endTime
              : new Date(e.target.value),
          );
        }}
        className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none"
      />
      <p
        id={`${id}-help`}
        role={blocked ? "alert" : undefined}
        className="mt-1 text-xs text-amber-800 dark:text-amber-300"
      >
        {t(blocked ? "save.longSession.blocked" : "save.longSession.help")}
      </p>
    </div>
  );
}
