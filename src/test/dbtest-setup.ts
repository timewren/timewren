/**
 * setupFile for `*.dbtest.ts`: kører før hver fil og dens import af `@/lib/db`.
 * Filer i `shared` deler proces og dermed `@/lib/db`'s forbindelser, så
 * databasen laves kun for den første fil i en proces.
 */
import { dbTestsEnabled, freshWorkerDatabase } from "./dbtest-databases";

const state = globalThis as { ttWorkerDatabase?: boolean };

if (dbTestsEnabled() && !state.ttWorkerDatabase) {
  state.ttWorkerDatabase = true;
  process.env.DATABASE_URL = await freshWorkerDatabase(
    process.env.DATABASE_URL as string,
    process.env.VITEST_POOL_ID as string,
  );
}
