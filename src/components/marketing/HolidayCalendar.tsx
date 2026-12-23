import { ICS_YEARS, icsPath } from "@/lib/marketing/helligdage-ics";
import { mk } from "./mk";

/** Årets helligdage som kalenderfil. Intet for år uden fil. */
export function HolidayCalendar({ year }: { year: number }) {
  if (!(ICS_YEARS as readonly number[]).includes(year)) return null;
  return (
    <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-[14px] border border-tt-streg bg-tt-flade p-5 sm:p-6">
      <div className="max-w-[52ch]">
        <h3 className={mk.h3}>Læg {year} i din kalender</h3>
        <p className="mt-1 text-base leading-relaxed text-tt-graa">
          Filen har de officielle helligdage og antal arbejdsdage den 1. i hver
          måned. Den virker i Outlook, Google Kalender og Apple Kalender og
          spærrer ikke for andre aftaler.
        </p>
      </div>
      <a href={icsPath(year)} download className={mk.btnSecondary}>
        Hent kalenderfil (.ics)
      </a>
    </div>
  );
}
