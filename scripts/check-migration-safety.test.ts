import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lintMigration } from "./lib/migration-safety.mjs";

const lint = (sql: string, options = {}) =>
  lintMigration(sql, { releasedVersions: ["0.40.1", "0.40.0"], ...options });
const rules = (sql: string, options = {}) =>
  lint(sql, options).map((finding) => finding.rule);

describe("rejected on existing tables", () => {
  it.each([
    ["DROP TABLE clients;", "drop"],
    ['DROP TABLE IF EXISTS "clients" CASCADE;', "drop"],
    ["DROP INDEX clients_idx;", "drop"],
    ["DROP TYPE status;", "drop"],
    ['ALTER TABLE "clients" DROP COLUMN "name";', "drop"],
    ["ALTER TABLE clients DROP name;", "drop"],
    ["alter table only public.clients drop column if exists name;", "drop"],
    ["ALTER TABLE clients DROP CONSTRAINT clients_uq;", "drop"],
    ['ALTER TABLE clients ADD COLUMN "c" text, DROP "d";', "drop"],
    ["ALTER TABLE clients RENAME COLUMN a TO b;", "rename"],
    ['ALTER TABLE clients RENAME "a" TO "b";', "rename"],
    ["ALTER TABLE clients RENAME TO customers;", "rename"],
    ["ALTER TYPE status RENAME VALUE 'a' TO 'b';", "rename"],
    ["ALTER INDEX a_idx RENAME TO b_idx;", "rename"],
    ["ALTER TABLE clients SET SCHEMA other;", "rename"],
    ["ALTER TABLE clients ALTER COLUMN a TYPE bigint;", "change-type"],
    [
      'ALTER TABLE clients ALTER "a" SET DATA TYPE numeric(10, 2) USING a::numeric;',
      "change-type",
    ],
    ["ALTER TABLE clients ALTER COLUMN a SET NOT NULL;", "set-not-null"],
    ["ALTER TABLE clients ALTER a SET DEFAULT 5;", "change-default"],
    ["ALTER TABLE clients ALTER COLUMN a DROP DEFAULT;", "change-default"],
    ["ALTER TABLE clients ADD COLUMN a text NOT NULL;", "required-column"],
    [
      'ALTER TABLE clients ADD COLUMN "a" text NOT NULL, ADD COLUMN "b" boolean DEFAULT false;',
      "required-column",
    ],
    [
      'ALTER TABLE clients ADD COLUMN "a" numeric(10, 2) NOT NULL;',
      "required-column",
    ],
    [
      "ALTER TABLE clients ADD COLUMN a text DEFAULT NULL NOT NULL;",
      "required-column",
    ],
    [
      "ALTER TABLE clients ADD COLUMN a text NOT NULL CHECK (a <> ' DEFAULT ');",
      "required-column",
    ],
    ["ALTER TABLE clients ADD COLUMN a int PRIMARY KEY;", "new-constraint"],
    ["ALTER TABLE clients ADD CONSTRAINT u UNIQUE (email);", "new-constraint"],
    [
      "ALTER TABLE clients ADD CONSTRAINT c CHECK (rate > 0);",
      "new-constraint",
    ],
    ["ALTER TABLE clients ADD CHECK (rate > 0);", "new-constraint"],
    ["ALTER TABLE clients ADD PRIMARY KEY (id);", "new-constraint"],
    [
      "ALTER TABLE clients ADD CONSTRAINT f FOREIGN KEY (owner) REFERENCES users(id);",
      "new-constraint",
    ],
    [
      "ALTER TABLE clients ADD COLUMN a int DEFAULT 1 UNIQUE;",
      "new-constraint",
    ],
    [
      "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS u ON clients USING btree (email);",
      "new-constraint",
    ],
    ["CREATE UNIQUE INDEX ON public.clients (lower(email));", "new-constraint"],
  ])("%s", (sql, rule) => {
    expect(rules(sql)).toEqual([rule]);
  });

  it("reads statements inside DO blocks", () => {
    const sql = `DO $$
      DECLARE r record;
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE column_name = 'a') THEN
          ALTER TABLE clients DROP COLUMN a;
        END IF;
      EXCEPTION WHEN undefined_column THEN null;
      END $$;`;
    expect(rules(sql)).toEqual(["drop"]);
    expect(rules(sql.replaceAll("$$", "$body$"))).toEqual(["drop"]);
  });

  it("reads the text of dynamic SQL", () => {
    expect(
      rules(
        "DO $$ BEGIN EXECUTE format('ALTER TABLE %I DROP COLUMN a', t); END $$;",
      ),
    ).toEqual(["drop"]);
    expect(
      rules("DO $$ BEGIN EXECUTE 'ALTER TABLE clients ' || action; END $$;"),
    ).toEqual(["dynamic-sql"]);
  });

  it("does not take IF NOT EXISTS as proof that a table is new", () => {
    const sql =
      "CREATE TABLE IF NOT EXISTS clients (id text); ALTER TABLE clients ADD COLUMN a text NOT NULL;";
    expect(rules(sql)).toEqual([]);
    expect(rules(sql, { existingTables: ["clients"] })).toEqual([
      "required-column",
    ]);
  });

  it("splits on drizzle's breakpoint when a semicolon is missing", () => {
    expect(
      rules(
        "ALTER TABLE a ADD COLUMN b text\n--> statement-breakpoint\nDROP TABLE c",
      ),
    ).toEqual(["drop"]);
  });

  it("reports the line of the statement", () => {
    expect(lint("SELECT 1;\n\n-- note\nDROP TABLE clients;")[0]).toMatchObject({
      line: 4,
    });
  });
});

describe("accepted", () => {
  it.each([
    [
      'CREATE TABLE IF NOT EXISTS "a" ("id" text PRIMARY KEY NOT NULL, "n" int NOT NULL UNIQUE);',
    ],
    ["ALTER TABLE clients ADD COLUMN IF NOT EXISTS a text;"],
    ["ALTER TABLE clients ADD a text;"],
    ["ALTER TABLE clients ADD COLUMN a boolean DEFAULT false NOT NULL;"],
    ["ALTER TABLE clients ADD COLUMN a bigserial NOT NULL;"],
    [
      "ALTER TABLE clients ADD COLUMN a int GENERATED ALWAYS AS (b + 1) STORED NOT NULL;",
    ],
    ["ALTER TABLE clients ADD COLUMN a text UNIQUE;"],
    [
      "ALTER TABLE clients ADD COLUMN a text REFERENCES users(id) ON DELETE SET NULL;",
    ],
    [
      "ALTER TABLE clients ADD COLUMN a text CHECK (a IN ('x', 'y') OR length(a) > 3);",
    ],
    ["ALTER TABLE clients ALTER COLUMN a DROP NOT NULL;"],
    ["CREATE INDEX IF NOT EXISTS i ON clients (a) WHERE a IS NOT NULL;"],
    ["CREATE TYPE status AS ENUM ('a', 'b');"],
    ["ALTER TYPE status ADD VALUE IF NOT EXISTS 'c';"],
    ["INSERT INTO settings (id) VALUES ('a') ON CONFLICT DO NOTHING;"],
    ["COMMENT ON TABLE clients IS 'never DROP TABLE; or RENAME';"],
    ["/* DROP TABLE clients; /* nested */ */ SELECT 1; -- DROP TABLE clients;"],
    [`SELECT 'it''s; DROP TABLE clients', "DROP", E'\\'; DROP TABLE x';`],
    [
      "DO $$ BEGIN CREATE TYPE s AS ENUM ('a'); EXCEPTION WHEN duplicate_object THEN null; END $$;",
    ],
  ])("%s", (sql) => {
    expect(rules(sql)).toEqual([]);
  });

  it("allows anything on a table created in the same file", () => {
    expect(
      rules(`CREATE TABLE "new" (id text);
        ALTER TABLE public.new ADD CONSTRAINT u UNIQUE (id);
        ALTER TABLE "new" ALTER COLUMN id SET NOT NULL;
        CREATE UNIQUE INDEX u2 ON "new" (id);`),
    ).toEqual([]);
  });

  it("allows a default on a column added in the same file", () => {
    const sql = `ALTER TABLE clients ADD COLUMN IF NOT EXISTS a boolean;
      ALTER TABLE clients ALTER COLUMN a SET DEFAULT true;`;
    expect(rules(sql)).toEqual([]);
    // Another column of the same table is still protected.
    expect(rules(sql.replace("COLUMN a SET", "COLUMN b SET"))).toEqual([
      "change-default",
    ]);
    // Old inserts now collide on the default.
    expect(rules(`${sql} CREATE UNIQUE INDEX u ON clients (a);`)).toEqual([
      "new-constraint",
    ]);
  });

  it("allows constraints that old writes cannot violate", () => {
    expect(
      rules(`ALTER TABLE clients ADD COLUMN ext_id text, ADD COLUMN kind text;
        CREATE UNIQUE INDEX u ON clients (owner, ext_id);
        ALTER TABLE clients ADD CONSTRAINT c CHECK (kind IN ('a', 'b'));
        ALTER TABLE clients ADD CONSTRAINT f FOREIGN KEY (ext_id) REFERENCES ext(id);`),
    ).toEqual([]);
    // With a default, two old inserts collide on the same value.
    expect(
      rules(`ALTER TABLE clients ADD COLUMN ext_id text DEFAULT 'x';
        CREATE UNIQUE INDEX u ON clients (ext_id);`),
    ).toEqual(["new-constraint"]);
    // NULLs collide here.
    expect(
      rules(`ALTER TABLE clients ADD COLUMN ext_id text;
        CREATE UNIQUE INDEX u ON clients (ext_id) NULLS NOT DISTINCT;`),
    ).toEqual(["new-constraint"]);
    // The check also reads a column that old releases write.
    expect(
      rules(`ALTER TABLE clients ADD COLUMN kind text;
        ALTER TABLE clients ADD CONSTRAINT c CHECK (kind = 'a' OR rate > 0);`),
    ).toEqual(["new-constraint"]);
  });
});

describe("checks on a column added in the same file", () => {
  // Old inserts leave the column out, so it gets NULL or its default. A check
  // rejects a row only when it is false, not when it is NULL.
  it.each([
    "a IS NOT NULL",
    '"clients"."a" is not null',
    "(a IS NOT NULL)",
    "a IS NOT NULL AND length(a) > 3",
    "a = 'x' AND (a <> 'y' AND a IS NOT NULL)",
    "NOT (a IS NULL)",
    "NOT a IS NULL",
    "a IS DISTINCT FROM NULL",
    "(a = 'x') IS TRUE",
    "a NOTNULL",
    "coalesce(a, '') <> ''",
    "num_nonnulls(a) = 1",
    "CASE WHEN a = 'x' OR a = 'y' THEN true ELSE false END",
  ])("rejects %s", (check) => {
    expect(
      rules(`ALTER TABLE clients ADD COLUMN a text CHECK (${check});`),
    ).toEqual(["new-constraint"]);
    expect(
      rules(`ALTER TABLE clients ADD COLUMN a text;
        ALTER TABLE clients ADD CONSTRAINT c CHECK (${check}) NOT VALID;`),
    ).toEqual(["new-constraint"]);
  });

  it.each([
    "a IS NULL OR a IN ('x', 'y')",
    '"clients"."a" IS NULL OR length("clients"."a") > 3',
    "(a IS NULL AND a IS NULL) OR (a IS NOT NULL AND a <> '')",
    "a BETWEEN 'a' AND 'f'",
    "a <> 'IS NOT NULL'",
  ])("accepts %s", (check) => {
    expect(
      rules(`ALTER TABLE clients ADD COLUMN a text CHECK (${check});`),
    ).toEqual([]);
  });

  it("takes the default into account", () => {
    const add = "ALTER TABLE clients ADD COLUMN a text DEFAULT 'x'";
    expect(rules(`${add} CHECK (a IS NOT NULL);`)).toEqual([]);
    expect(rules(`${add} CHECK (a IS NULL);`)).toEqual(["new-constraint"]);
  });

  it("reads every check of the column", () => {
    expect(
      rules(
        "ALTER TABLE clients ADD COLUMN a text CHECK (a <> '') CHECK (a IS NOT NULL);",
      ),
    ).toEqual(["new-constraint"]);
  });
});

describe("statements that need a review note", () => {
  it.each([
    ["UPDATE clients SET a = CASE WHEN b THEN 1 ELSE 2 END;", "rewrites-data"],
    ["DELETE FROM clients WHERE a = 1;", "rewrites-data"],
    ["TRUNCATE clients;", "rewrites-data"],
    ["WITH x AS (SELECT 1) UPDATE clients SET a = 1 FROM x;", "rewrites-data"],
    [
      "INSERT INTO s (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1;",
      "rewrites-data",
    ],
    ["ALTER TABLE clients ENABLE ROW LEVEL SECURITY;", "unknown"],
    [
      "CREATE TRIGGER t BEFORE INSERT ON clients EXECUTE FUNCTION f();",
      "unknown",
    ],
    ["CREATE OR REPLACE FUNCTION f() RETURNS int AS $$ x $$;", "unknown"],
    ["GRANT ALL ON clients TO x;", "unknown"],
  ])("%s", (sql, rule) => {
    expect(rules(sql)).toEqual([rule]);
    expect(
      rules(`-- migration-lint: reviewed only fills the new column\n${sql}`),
    ).toEqual([]);
    expect(rules(`-- migration-lint: reviewed\n${sql}`)).toEqual([
      rule,
      "bad-annotation",
    ]);
  });
});

describe("contract step", () => {
  const drop = "ALTER TABLE clients DROP COLUMN old_name;";

  it("needs a released version that stopped using the object", () => {
    expect(
      rules(
        `-- migration-lint: contract v0.40.0 stopped reading old_name\n${drop}`,
      ),
    ).toEqual([]);
    expect(
      rules(
        `-- migration-lint: contract v0.41.0 stopped reading old_name\n${drop}`,
      ),
    ).toEqual(["drop", "bad-annotation"]);
    expect(rules(`-- migration-lint: contract v0.40.0\n${drop}`)).toEqual([
      "drop",
      "bad-annotation",
    ]);
  });

  it("is not opened by a review note", () => {
    expect(
      rules(`-- migration-lint: reviewed nobody uses old_name\n${drop}`),
    ).toEqual(["drop"]);
  });

  it("does not open a required column, which breaks every older release", () => {
    expect(
      rules(
        "-- migration-lint: contract v0.40.0 stopped reading old_name\nALTER TABLE clients ADD COLUMN a text NOT NULL;",
      ),
    ).toEqual(["required-column"]);
  });

  it("covers the statement it follows on the same line", () => {
    expect(
      lint(
        "DROP TABLE a; -- migration-lint: contract v0.40.0 stopped reading a\nDROP TABLE b;",
      ),
    ).toMatchObject([{ rule: "drop", line: 2 }]);
  });

  it("covers only the next statement", () => {
    expect(
      rules(
        `-- migration-lint: contract v0.40.0 stopped reading old_name\n${drop}\nDROP TABLE clients;`,
      ),
    ).toEqual(["drop"]);
  });
});

describe("check-migration-safety.mjs", () => {
  const root = mkdtempSync(join(tmpdir(), "migration-safety-"));
  afterAll(() => rmSync(root, { recursive: true }));

  function run(name: string, sql: string | null) {
    const cwd = join(root, name);
    mkdirSync(cwd, { recursive: true });
    cpSync("drizzle", join(cwd, "drizzle"), {
      recursive: true,
      filter: (source) => !source.endsWith("_snapshot.json"),
    });
    cpSync("CHANGELOG.md", join(cwd, "CHANGELOG.md"));
    if (sql !== null) {
      const file = join(cwd, "drizzle/meta/_journal.json");
      const journal = JSON.parse(readFileSync(file, "utf8"));
      const last = journal.entries.at(-1);
      // A low number must not hide a new migration: the journal decides.
      journal.entries.push({
        ...last,
        idx: last.idx + 1,
        when: last.when + 1000,
        tag: "0001_a_new_one",
      });
      writeFileSync(file, JSON.stringify(journal));
      writeFileSync(join(cwd, "drizzle/0001_a_new_one.sql"), sql);
    }
    return spawnSync(
      process.execPath,
      [resolve("scripts/check-migration-safety.mjs")],
      { cwd, encoding: "utf8" },
    );
  }

  it("passes on the migrations in the repository", () => {
    const result = run("current", null);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("fails on a new migration that drops a column", () => {
    const result = run("drop", "ALTER TABLE clients DROP COLUMN name;");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("drizzle/0001_a_new_one.sql:1");
    expect(result.stderr).toContain("docs/RELEASING.md");
  });

  it("knows the tables of earlier migrations", () => {
    const result = run(
      "existing",
      'CREATE TABLE IF NOT EXISTS clients (id text); ALTER TABLE "clients" ADD COLUMN a text NOT NULL;',
    );
    expect(result.status).toBe(1);
  });

  it("passes on an additive migration", () => {
    expect(
      run("additive", "ALTER TABLE clients ADD COLUMN IF NOT EXISTS a text;")
        .status,
    ).toBe(0);
  });

  it("runs in npm run check", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts.check).toContain("node scripts/check-migration-safety.mjs");
  });
});
