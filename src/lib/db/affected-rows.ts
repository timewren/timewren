/**
 * Rows an INSERT, UPDATE or DELETE without `returning()` touched. postgres.js
 * reports it as `count` on the result; drizzle's types do not show it.
 */
export function affectedRows(result: unknown): number {
  return Number((result as { count?: number | null } | null)?.count ?? 0);
}
