/** The parts of acquisition-funnel.ts the browser needs (no database imports). */

// Uppercase: utm_source is lowercased, so a link cannot produce these two

/** Source of a sign-up without attribution (mostly: no marketing consent). */
export const UNKNOWN_SOURCE = "UNKNOWN";
/** The sources after the largest MAX_SOURCES, added together. */
export const OTHER_SOURCE = "OTHER";
export const MAX_SOURCES = 12;

/** Step conversion in percent, or null when the previous step is empty. */
export function stepRate(
  value: number,
  previous: number | null,
): number | null {
  return previous ? (value / previous) * 100 : null;
}
