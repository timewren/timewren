import type { emailPreferences } from "@/lib/db/schema";

const NON_ESSENTIAL = [
  "weeklyReport",
  "monthlyReport",
  "unbilledReminder",
  "tipsAndTricks",
  "productUpdates",
] as const satisfies readonly (keyof typeof emailPreferences.$inferSelect)[];

/**
 * Har brugeren afmeldt alt med linket i en mail? Både vores eget link
 * (/api/unsubscribe) og Resends slår alle fem fra; ét enkelt fravalg er ikke
 * nok. Bruges til servicemails uden egen kontakt.
 */
export function hasUnsubscribedFromAll(
  prefs:
    | Partial<Record<(typeof NON_ESSENTIAL)[number], boolean | null>>
    | null
    | undefined,
): boolean {
  return !!prefs && NON_ESSENTIAL.every((key) => prefs[key] === false);
}
