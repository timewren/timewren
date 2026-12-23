// Every new migration must be expand-only: the previous release keeps running
// on the migrated database, both when environments share a database and after a
// rollback. Fails on anything else. Rules and exceptions: docs/RELEASING.md,
// "Expand-only migrations". Reads files only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createdTables, lintMigration } from "./lib/migration-safety.mjs";
import { formatVersion, isReleased, parseChangelog } from "./release/lib.mjs";

// The rules apply from the migration after this one.
const BASELINE = "0176_activation_milestones";

const read = (...path) => readFileSync(join(process.cwd(), ...path), "utf8");
const tags = JSON.parse(read("drizzle", "meta", "_journal.json")).entries.map(
  (entry) => entry.tag,
);
const baseline = tags.indexOf(BASELINE);
if (baseline === -1) {
  console.error(`${BASELINE} is missing from drizzle/meta/_journal.json.`);
  process.exit(1);
}

const releasedVersions = parseChangelog(read("CHANGELOG.md"))
  .filter(isReleased)
  .map((section) => formatVersion(section.version));

const existingTables = [];
let problems = 0;
// The journal decides what is new, not the number in the file name.
for (const [index, tag] of tags.entries()) {
  const sql = read("drizzle", `${tag}.sql`);
  if (index > baseline) {
    for (const finding of lintMigration(sql, {
      existingTables,
      releasedVersions,
    })) {
      problems++;
      console.error(
        `drizzle/${tag}.sql:${finding.line} [${finding.rule}] ${finding.message}`,
      );
    }
  }
  existingTables.push(...createdTables(sql));
}

if (problems > 0) {
  console.error(
    `\n${problems} problem(s): migrations must be expand-only, because the previous release still runs on the same database.\nSee docs/RELEASING.md, "Expand-only migrations".`,
  );
  process.exit(1);
}
console.log(
  `OK: ${tags.length - baseline - 1} migration(s) after ${BASELINE} are expand-only.`,
);
