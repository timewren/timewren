import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve("scripts/check-migration-journal.mjs");
const CHECKPOINT = { tag: "0160_test_account_classification", when: 100 };
let dir: string;

const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: dir, stdio: "pipe" },
  );

function writeJournal(...entries: { tag: string; when: number }[]) {
  const all = [CHECKPOINT, ...entries];
  mkdirSync(join(dir, "drizzle/meta"), { recursive: true });
  for (const { tag } of all)
    writeFileSync(join(dir, `drizzle/${tag}.sql`), "select 1;");
  writeFileSync(
    join(dir, "drizzle/meta/_journal.json"),
    JSON.stringify({ entries: all.map((e, idx) => ({ idx, ...e })) }),
  );
}

function check(base?: string) {
  const env = { ...process.env };
  delete env.MIGRATION_BASE;
  if (base) env.MIGRATION_BASE = base;
  return spawnSync("node", [script], { cwd: dir, env, encoding: "utf8" });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "journal-"));
  git("init", "-q");
  writeJournal({ tag: "0186_indexes", when: 300 });
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("check-migration-journal", () => {
  it("rejects a new migration older than the newest one on the base", () => {
    writeJournal(
      { tag: "0177_columns", when: 200 },
      { tag: "0186_indexes", when: 300 },
    );
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("0177_columns");
    expect(result.stderr).not.toContain("0186_indexes");
    expect(check("HEAD").status).toBe(1);
  });

  it("accepts a new migration that is newer than the base", () => {
    writeJournal(
      { tag: "0186_indexes", when: 300 },
      { tag: "0187_columns", when: 301 },
    );
    expect(check().status).toBe(0);
  });

  it("fails when the requested base cannot be read", () => {
    expect(check("no-such-ref").status).toBe(1);
  });

  it("still runs without git history, as in the published source", () => {
    rmSync(join(dir, ".git"), { recursive: true });
    expect(check().status).toBe(0);
  });
});
