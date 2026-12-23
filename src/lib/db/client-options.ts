import type postgres from "postgres";

const DEFAULT_POOL_MAX = 20;

/** A whole number above zero, otherwise undefined (unset, empty or invalid). */
function positiveInt(value: string | undefined): number | undefined {
  const parsed = Number(value?.trim() || Number.NaN);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Pool size and time limits from the environment. The limits apply to the
 * app's own connections only: migrations and pg_dump open their own. Without
 * the variables there is no limit, and PostgreSQL's settings decide.
 */
export function databaseClientOptions(
  env: Record<string, string | undefined> = process.env,
) {
  const statementTimeout = positiveInt(env.DATABASE_STATEMENT_TIMEOUT_MS);
  const lockTimeout = positiveInt(env.DATABASE_LOCK_TIMEOUT_MS);
  return {
    max: positiveInt(env.DATABASE_POOL_MAX) ?? DEFAULT_POOL_MAX,
    idle_timeout: 30,
    // CI's model-tests (`*.dbtest.ts`) bruger denne klient på delte runnere,
    // hvor Postgres kan være længe om at åbne en backend; de sætter 60 s.
    // Prod: 10 s.
    connect_timeout: Number(env.DATABASE_CONNECT_TIMEOUT) || 10,
    ...((statementTimeout || lockTimeout) && {
      connection: {
        ...(statementTimeout && { statement_timeout: statementTimeout }),
        ...(lockTimeout && { lock_timeout: lockTimeout }),
      },
    }),
  } satisfies postgres.Options<Record<string, postgres.PostgresType>>;
}
