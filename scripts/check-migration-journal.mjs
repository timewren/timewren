// Guard against migration drift: every .sql file in drizzle/ must have an
// entry in drizzle/meta/_journal.json — otherwise `drizzle migrate` silently
// skips it and the schema quietly diverges from what the code expects.
// (Exactly this happened with the orphan 0002_add_performance_and_integrity,
// see docs/legacy-migrations/README.md.)
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const drizzleDir = join(process.cwd(), "drizzle");
const journal = JSON.parse(
  readFileSync(join(drizzleDir, "meta", "_journal.json"), "utf8"),
);
const journalTags = new Set(journal.entries.map((e) => e.tag));

// Drizzle resumes by timestamp, and the SQL bootstrap covers the prefix
// through 0160. Later migrations must always advance that cursor.
const checkpointIndex = journal.entries.findIndex(
  (entry) => entry.tag === "0160_test_account_classification",
);
if (
  checkpointIndex === -1 ||
  journal.entries
    .slice(checkpointIndex + 1)
    .some(
      (entry, index) =>
        entry.when <= journal.entries[checkpointIndex + index].when,
    )
) {
  console.error(
    "Migration timestamps after 0160 must increase in journal order. See docs/SETUP.MD for db:generate.",
  );
  process.exit(1);
}

// A database that already ran the newest migration on the base branch skips
// everything older, without an error. So a migration that is new here must be
// newer than all of them, also when the branches were numbered in advance.
// CI sets MIGRATION_BASE (docs/ci.md); without git history there is no base.
const base = process.env.MIGRATION_BASE || "origin/main";
let baseEntries = [];
try {
  baseEntries = JSON.parse(
    execFileSync("git", ["show", `${base}:./drizzle/meta/_journal.json`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  ).entries;
} catch (error) {
  if (process.env.MIGRATION_BASE) {
    console.error(`Cannot read the migration journal on ${base}:`, error);
    process.exit(1);
  }
}
const baseTags = new Set(baseEntries.map((e) => e.tag));
const newestOnBase = Math.max(0, ...baseEntries.map((e) => e.when));
const skipped = journal.entries.filter(
  (e) => !baseTags.has(e.tag) && e.when <= newestOnBase,
);
if (skipped.length > 0) {
  console.error(
    `These migrations are older than the newest one on ${base}, so a database that is up to date would skip them:\n  ${skipped.map((e) => e.tag).join("\n  ")}\n` +
      `Move them to the end of the journal with "when" above ${newestOnBase}, in the same order. See docs/SETUP.MD.`,
  );
  process.exit(1);
}

const sqlFiles = readdirSync(drizzleDir)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => f.replace(/\.sql$/, ""));

const orphans = sqlFiles.filter((f) => !journalTags.has(f));
const missing = [...journalTags].filter((t) => !sqlFiles.includes(t));

if (orphans.length > 0) {
  console.error(
    `FEJL: .sql-filer i drizzle/ uden entry i meta/_journal.json (køres ALDRIG af drizzle migrate):\n  ${orphans.join("\n  ")}\n` +
      "Journalfør migrationen korrekt (npm run db:generate) eller flyt filen til docs/legacy-migrations/.",
  );
  process.exit(1);
}

if (missing.length > 0) {
  console.error(
    `FEJL: journal-entries uden tilhørende .sql-fil i drizzle/:\n  ${missing.join("\n  ")}`,
  );
  process.exit(1);
}

console.log(
  `OK: ${sqlFiles.length} migrationsfiler matcher journalens ${journalTags.size} entries.`,
);
