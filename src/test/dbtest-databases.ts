/**
 * Databaser til `*.dbtest.ts` (vitest.dbtest.config.ts). Hver testproces får en
 * frisk kopi af DATABASE_URL's database (repoets schema uden testdata), så
 * filerne kan køre samtidig, selv om fx cron-tests rører alle rækker.
 * DATABASE_URL's egen database er kun skabelon, og ingen må være forbundet til
 * den under kørslen: Postgres kan ikke kopiere den imens.
 */
import postgres from "postgres";

export const dbTestsEnabled = () =>
  process.env.TT_DB_TESTS === "1" && !!process.env.DATABASE_URL;

const databaseName = (url: string) =>
  decodeURIComponent(new URL(url).pathname.slice(1));

/** Forbundet til vedligeholdelses-databasen, aldrig til skabelonen. */
function adminClient(url: string) {
  return postgres(url, {
    database: "postgres",
    max: 1,
    connect_timeout: 60,
    onnotice: () => {},
  });
}

const workerDatabase = (source: string, poolId: string) =>
  `${source}_w${poolId}`;

/** Giver workeren en frisk kopi af skabelonen og returnerer dens URL. */
export async function freshWorkerDatabase(url: string, poolId: string) {
  const source = databaseName(url);
  const name = workerDatabase(source, poolId);
  const sql = adminClient(url);
  try {
    await sql.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    // FILE_COPY: standarden skriver hele kopien i WAL, og det fylder på CI's
    // tmpfs, når det sker for hver fil.
    await sql.unsafe(
      `CREATE DATABASE "${name}" TEMPLATE "${source}" STRATEGY FILE_COPY`,
    );
  } finally {
    await sql.end();
  }
  const own = new URL(url);
  own.pathname = `/${encodeURIComponent(name)}`;
  return own.toString();
}

export async function dropWorkerDatabases(url: string, workers: number) {
  const source = databaseName(url);
  const sql = adminClient(url);
  try {
    for (let id = 1; id <= workers; id++) {
      await sql.unsafe(
        `DROP DATABASE IF EXISTS "${workerDatabase(source, String(id))}" WITH (FORCE)`,
      );
    }
  } finally {
    await sql.end();
  }
}
