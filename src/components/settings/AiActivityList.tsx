"use client";

import { useLocale, useTranslations } from "next-intl";
import { toIntlLocale } from "@/i18n/format-locale";
import { trpc } from "@/providers/trpc-provider";

/**
 * Hvad brugerens AI-apps og API-nøgler har ændret de seneste 30 dage (#912):
 * "ChatGPT: 3 tidsposter oprettet". Vises kun, når der er noget at vise.
 */
export function AiActivityList() {
  const t = useTranslations("settingsAiApps");
  const locale = useLocale();
  const { data: activity } = trpc.connectedApps.activity.useQuery();
  if (!activity?.length) return null;

  // Dagen er allerede en dansk kalenderdag
  const formatDay = (day: string) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString(toIntlLocale(locale), {
      day: "numeric",
      month: "short",
    });

  return (
    <div className="mt-6 border-t border-gray-200 pt-6 dark:border-gray-700">
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
        {t("activityTitle")}
      </h3>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
        {t("activityIntro")}
      </p>
      <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-800">
        {activity.map((a) => (
          <li
            key={`${a.appName}-${a.tool}-${a.day}`}
            className="flex items-baseline justify-between gap-4 py-2 text-sm"
          >
            <span className="min-w-0 text-gray-700 dark:text-gray-300">
              <span className="font-medium text-gray-900 dark:text-white">
                {a.appName || t("defaultName")}
              </span>
              {": "}
              {t.has(`activity.${a.tool}` as "activity.other")
                ? t(`activity.${a.tool}` as "activity.other", {
                    count: a.count,
                  })
                : t("activity.other", { count: a.count })}
            </span>
            <time
              dateTime={a.day}
              className="shrink-0 text-xs text-gray-500 dark:text-gray-400"
            >
              {formatDay(a.day)}
            </time>
          </li>
        ))}
      </ul>
    </div>
  );
}
