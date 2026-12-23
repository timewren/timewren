import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";

/**
 * - `ok`: databasen har mindst de migrationer, koden er bygget med. Foran er
 *   også ok: sådan ser det ud efter en rollback, og når to miljøer deler
 *   database.
 * - `behind`: en migration mangler, så forespørgsler kan ramme kolonner, der
 *   ikke findes. Den eneste status, der fælder /api/health.
 * - `unknown`: kan ikke afgøres (db:push uden migrationstabel, ingen journal
 *   eller ingen adgang til drizzle-skemaet).
 * - `disabled`: slået fra med HEALTH_SCHEMA_CHECK=off.
 */
export type SchemaStatus = "ok" | "behind" | "unknown" | "disabled";

interface Database {
  execute(query: ReturnType<typeof sql>): PromiseLike<unknown>;
}

const INSUFFICIENT_PRIVILEGE = "42501";

// 0160: herfra stiger tidsstemplerne altid (scripts/check-migration-journal.mjs),
// og bootstrap og baseline registrerer alt til og med den. Ældre huller er
// uskadelige: 0034 og 0037 blev i sin tid sprunget over på trinvist migrerede
// databaser og er siden dækket af skemarettelserne i scripts/migrate-safe.ts.
const CHECKPOINT = 1795000000000;

// Healthchecket kører hvert 15. sekund, og en database går ikke baglæns under
// en kørende proces, så et ok huskes. Alt andet spørges der om igen.
let confirmed = false;

/** Tidsstemplerne fra 0160 og frem på de migrationer, koden er bygget med. */
async function bundledMigrations(): Promise<number[] | null> {
  try {
    const file = path.join(process.cwd(), "drizzle", "meta", "_journal.json");
    const journal = JSON.parse(await readFile(file, "utf8")) as {
      entries: { when: number }[];
    };
    const bundled = journal.entries
      .map((entry) => entry.when)
      .filter((when) => when >= CHECKPOINT);
    return bundled.length > 0 ? bundled : null;
  } catch (error) {
    console.error("[Health] Migration journal could not be read:", error);
    return null;
  }
}

async function compareWithDatabase(
  db: Database,
  bundled: number[],
): Promise<SchemaStatus> {
  const [tables] = (await db.execute(sql`
    select to_regclass('drizzle.__drizzle_migrations') is not null as tracked,
           to_regclass('public."user"') is not null as installed
  `)) as { tracked: boolean; installed: boolean }[];
  // Uden tabellen: enten db:push (skemaet findes) eller en tom database, hvor
  // den første migrering fejlede, før den nåede at oprette noget.
  if (!tables?.tracked) return tables?.installed ? "unknown" : "behind";

  // Hver enkelt skal findes, ikke kun den nyeste: Drizzles migrator springer en
  // migration over, når en anden gren har registreret en nyere i samme database.
  const rows = (await db.execute(sql`
    select created_at::text as "when" from drizzle.__drizzle_migrations
    where created_at >= ${CHECKPOINT}
  `)) as { when: string }[];
  const applied = new Set(rows.map((row) => Number(row.when)));
  return bundled.every((when) => applied.has(when)) ? "ok" : "behind";
}

function isPermissionError(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: unknown };
  return (
    code === INSUFFICIENT_PRIVILEGE ||
    (cause as { code?: string } | undefined)?.code === INSUFFICIENT_PRIVILEGE
  );
}

/** Kaster ved databasefejl; kalderen melder dem som `error`. */
export async function checkSchema(db: Database): Promise<SchemaStatus> {
  if (process.env.HEALTH_SCHEMA_CHECK === "off") return "disabled";
  if (confirmed) return "ok";

  const bundled = await bundledMigrations();
  if (bundled === null) return "unknown";

  try {
    const status = await compareWithDatabase(db, bundled);
    confirmed = status === "ok";
    return status;
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    return "unknown";
  }
}
