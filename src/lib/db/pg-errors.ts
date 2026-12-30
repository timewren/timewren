/**
 * Genkend Postgres-fejlkoder på tværs af postgres-js (fejlen har `code`
 * direkte) og Drizzle (som pakker den ind i `cause`).
 */
export function pgErrorCode(err: unknown): string | null {
  let current: unknown = err;
  for (
    let depth = 0;
    depth < 5 && current && typeof current === "object";
    depth++
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Forbindelsen til databasen brast eller kunne ikke åbnes. */
const CONNECTION_CODES = new Set([
  // postgres.js
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT",
  // Node
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

/**
 * SQLSTATE, hvor samme sætning kan lykkes senere: 08 forbindelse, 40 deadlock
 * og serialisering, 53 mangel på ressourcer, 57 afbrudt eller under genstart,
 * 58 systemfejl, 55P03 lås optaget og 25006 kun læsning (under et skift).
 */
const TEMPORARY_SQLSTATE = /^(?:(?:08|40|53|57|58)[0-9A-Z]{3}|55P03|25006)$/;

/**
 * Er fejlen midlertidig, så det samme arbejde kan lykkes senere? Alt andet,
 * også en ukendt fejl, er varigt: forkerte data, en brudt regel, en kolonne,
 * der mangler, eller en fejl i vores egen kode bliver ikke bedre af et nyt
 * forsøg.
 */
export function isTemporaryDatabaseError(err: unknown): boolean {
  const code = pgErrorCode(err);
  return (
    code !== null &&
    (CONNECTION_CODES.has(code) || TEMPORARY_SQLSTATE.test(code))
  );
}

/** 23505 — unique_violation (fx et unikt indeks fangede en race). */
export function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === "23505";
}
