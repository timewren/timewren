const seen = new Set<string>();

/**
 * With `TRPC_LOG_FIRST_USE=1`: one log line the first time this process runs a
 * procedure. Procedures that never appear in a month of logs have no callers
 * and can be removed. Only the name is logged, never the user or the input.
 */
export function noteProcedureUse(path: string): void {
  if (process.env.TRPC_LOG_FIRST_USE !== "1" || seen.has(path)) return;
  seen.add(path);
  console.info(`[trpc-first-use] ${path}`);
}
