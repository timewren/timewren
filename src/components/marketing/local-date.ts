/**
 * The day of `date` as "YYYY-MM-DD" in the local time zone. Same as
 * `toLocalDateStr` in `@/lib/format`, without the message catalogs that
 * module would add to the public pages.
 */
export function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
