import type { Locale } from "@/lib/brands/registry";

/*
 * Små tekster på guide-siderne (oversigt, artikel, CTA-boks). Artiklerne selv
 * ligger i content/guides. Sprog uden egne tekster bruger engelsk.
 */

export interface GuidesUi {
  siteName: string;
  /** Navigationslinket og breadcrumb. */
  guides: string;
  indexTitle: string;
  indexDescription: string;
  indexLead: string;
  feedTitle: string;
  rss: string;
  by: string;
  published: string;
  updated: string;
  readingTime: (minutes: number) => string;
  breadcrumb: string;
  contents: string;
  related: string;
  ctaTitle: string;
  ctaText: string;
  ctaCloud: string;
  ctaSelfHost: string;
  ctaNote: string;
}

const en: GuidesUi = {
  siteName: "TimeWren",
  guides: "Guides",
  indexTitle: "Time tracking and prepaid hours guides | TimeWren",
  indexDescription:
    "Practical guides for freelancers and consultants: tracking retainer hours, prepaid hours, billable time, self-hosting and AI agents.",
  indexLead:
    "How many hours does a client have left? What goes on the invoice? Work through examples of prepaid hours, billing and running your own time tracker.",
  feedTitle: "TimeWren guides",
  rss: "RSS feed",
  by: "By",
  published: "Published",
  updated: "Updated",
  readingTime: (m) => `${m} min read`,
  breadcrumb: "Breadcrumb",
  contents: "In this guide",
  related: "Related guides",
  ctaTitle: "Track your first project with TimeWren",
  ctaText:
    "The European alternative to Toggl, Clockify and Harvest. Open source, hosted in the EU or on your own server.",
  ctaCloud: "Try TimeWren Cloud",
  ctaSelfHost: "Self-host TimeWren",
  ctaNote:
    "Solo, Team and Business include a trial. A card is required. Cancel before the trial ends to avoid a charge.",
};

const de: GuidesUi = {
  siteName: "TimeWren",
  guides: "Ratgeber",
  indexTitle: "Zeiterfassung und Stundenkontingente | TimeWren",
  indexDescription:
    "Praktische Ratgeber für Freelancer und Berater: Stundenkontingente verwalten, abrechenbare Zeit erfassen und Zeiterfassung selbst hosten.",
  indexLead:
    "Wie viele Stunden hat dein Kunde noch übrig? Was gehört auf die Rechnung? Die Beispiele zeigen dir, wie du Stundenkontingente verwaltest, abrechnest und deine Zeiterfassung selbst hostest.",
  feedTitle: "TimeWren Ratgeber",
  rss: "RSS-Feed",
  by: "Von",
  published: "Veröffentlicht",
  updated: "Aktualisiert",
  readingTime: (m) => `${m} Min. Lesezeit`,
  breadcrumb: "Brotkrumen",
  contents: "In diesem Ratgeber",
  related: "Weitere Ratgeber",
  ctaTitle: "Erfasse dein erstes Projekt mit TimeWren",
  ctaText:
    "Die europäische Alternative zu Toggl, Clockify und Harvest. Open Source, gehostet in der EU oder auf deinem eigenen Server.",
  ctaCloud: "TimeWren Cloud testen",
  ctaSelfHost: "TimeWren selbst hosten",
  ctaNote:
    "Für die Testphase bei Solo, Team und Business brauchst du eine Karte. Kündige vor Ablauf der Testphase, wenn du nichts bezahlen möchtest.",
};

export const GUIDES_UI: Record<Locale, GuidesUi> = {
  en,
  de,
  da: en,
  es: en,
};

/** Datoen som "18 December 2026" / "18. Dezember 2026" (ingen tidszone-drift). */
export function formatGuideDate(iso: string, locale: Locale): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}
