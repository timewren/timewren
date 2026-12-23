import {
  commonDaysOff,
  officialHolidays,
  WEEKDAY_NAMES,
  weekdayOf,
} from "@/lib/marketing/workdays";

function formatDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("da-DK", {
    day: "numeric",
    month: "long",
  });
}

/**
 * Dato, ugedag og navn. `optional` viser dagene, mange har fri, uden at de er
 * helligdage (grundlovsdag, juleaftensdag, nytårsaftensdag).
 */
export function HelligdageTable({
  year,
  optional = false,
}: {
  year: number;
  optional?: boolean;
}) {
  const rows = optional ? commonDaysOff(year) : officialHolidays(year);
  return (
    <div className="overflow-x-auto rounded-[14px] border border-tt-streg">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-tt-streg text-tt-graa">
          <tr>
            <th scope="col" className="px-3 py-3 sm:px-4 font-medium">
              Dato
            </th>
            <th scope="col" className="px-3 py-3 sm:px-4 font-medium">
              Ugedag
            </th>
            <th scope="col" className="px-3 py-3 sm:px-4 font-medium">
              {optional ? "Dag (ikke helligdag)" : "Helligdag"}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-tt-streg">
          {rows.map((r) => {
            const day = weekdayOf(r.date);
            return (
              <tr key={r.date}>
                <td className="whitespace-nowrap px-3 py-3 sm:px-4">
                  <time dateTime={r.date}>{formatDate(r.date)}</time>
                </td>
                <td className="px-3 py-3 sm:px-4">
                  {WEEKDAY_NAMES[day]}
                  {day === 0 || day === 6 ? (
                    <span className="block text-tt-graa sm:ml-1 sm:inline">
                      (weekend)
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-3 sm:px-4 font-medium text-tt-blaek">
                  {r.name}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
