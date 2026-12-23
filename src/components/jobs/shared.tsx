"use client";

import type { ReactNode } from "react";
import { toIntlLocale } from "@/i18n/format-locale";
import { copenhagenToday } from "@/lib/time/copenhagen";

/** Felter i sagsformularerne: 44 px høje på mobil (BRAND.md), 32 px på desktop. */
export const fieldClass =
  "min-h-11 w-full rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-base text-gray-900 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20 sm:min-h-8 sm:text-sm dark:border-gray-700 dark:bg-gray-900 dark:text-white";

export const labelClass =
  "mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300";

export function todayStr(): string {
  return copenhagenToday();
}

export function formatMoney(locale: string, n: number | string): string {
  return Number(n).toLocaleString(toIntlLocale(locale), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatNumber(
  locale: string,
  n: number | string,
  digits = 2,
): string {
  return Number(n).toLocaleString(toIntlLocale(locale), {
    maximumFractionDigits: digits,
  });
}

export function formatDate(locale: string, date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(
    toIntlLocale(locale),
    {
      day: "numeric",
      month: "short",
    },
  );
}

export function JobCard({
  id,
  icon,
  title,
  aside,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="rounded-xl border border-gray-200/80 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-gray-400" aria-hidden="true">
            {icon}
          </span>
          <h2
            id={id}
            className="text-sm font-semibold text-gray-900 dark:text-white"
          >
            {title}
          </h2>
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}
