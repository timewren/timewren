import { legalCopyT } from "@/i18n/legal-copy";
import { MAIL_CORRECTED_ON } from "@/lib/brands/timewren-site-copy";

const longDate = (date: string) =>
  new Intl.DateTimeFormat("da-DK", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(date));

/** "Sidst opdateret" på /tillid, /gdpr og /privacy: dagen, rettelsen udgives. */
export const LEGAL_PAGES_UPDATED = longDate(MAIL_CORRECTED_ON ?? "2026-12-30");

/**
 * Noten om, hvad der er rettet. Den udgives sammen med rettelsen om mails og
 * har samme dato. Skjult, til den er sat.
 */
export function CorrectionNote() {
  if (!MAIL_CORRECTED_ON) return null;
  const t = legalCopyT();
  const date = longDate(MAIL_CORRECTED_ON);
  return (
    <p className="mb-8 rounded-xl border border-gray-200 bg-gray-50 p-5 text-sm text-gray-700">
      {t("corrections.backup", { date })} {t("corrections.scaleway")}
    </p>
  );
}
