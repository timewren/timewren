"use client";

import { openCookieSettings } from "./CookieConsentClient";

/** Åbner cookievalget igen, så et samtykke er lige så let at trække tilbage. */
export function CookieSettingsButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      onClick={openCookieSettings}
      className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50"
    >
      {label}
    </button>
  );
}
