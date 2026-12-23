"use client";

import { useId, useState } from "react";
import {
  monthTimesheetCsv,
  monthTimesheetName,
} from "@/lib/marketing/month-timesheet";
import { MONTH_NAMES } from "@/lib/marketing/workdays";
import { trackCalculatorStep } from "@/lib/umami-events";
import { mk } from "./mk";

/**
 * Henter en timeseddel for den valgte måned. Filen laves i browseren, så
 * hverken måned eller timetal forlader siden.
 */
export function MonthTimesheet({
  tool,
  year,
  hoursPerWeek = 37,
}: {
  tool: "arbejdstimer-pr-maaned" | "arbejdsdage" | "timeseddel-skabelon";
  year: number;
  hoursPerWeek?: number;
}) {
  const id = useId();
  const [month, setMonth] = useState(0);

  const download = () => {
    const url = URL.createObjectURL(
      new Blob([monthTimesheetCsv(year, month, hoursPerWeek)], {
        type: "text/csv;charset=utf-8",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = monthTimesheetName(year, month);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    trackCalculatorStep(tool, "timesheet");
  };

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div>
        <label
          htmlFor={`${id}-month`}
          className="mb-1 block text-sm font-medium text-tt-blaek"
        >
          Måned
        </label>
        <select
          id={`${id}-month`}
          value={month}
          onChange={(e) => setMonth(Number(e.target.value))}
          className="min-h-11 rounded-lg border border-tt-kant bg-tt-papir px-3 text-base text-tt-blaek"
        >
          {MONTH_NAMES.map((name, m) => (
            <option key={name} value={m}>
              {name} {year}
            </option>
          ))}
        </select>
      </div>
      <button type="button" onClick={download} className={mk.btnSecondary}>
        Hent timeseddel (CSV)
      </button>
    </div>
  );
}
