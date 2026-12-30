#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Installs the previous published release, adds data, upgrades it and checks
// that nothing was lost. Needs Docker; removes everything it creates.
//
//   node scripts/ci/upgrade-smoke.mjs --version 1.3.0 [--image REF] [--from 1.2.3]
//     Upgrades to an image (default: the published one for --version) with this
//     checkout's Compose file, and tests a failing migration and a rollback too.
//     Runs in image.yml before a release gets its tags.
//   node scripts/ci/upgrade-smoke.mjs --migrations-only [--from 1.2.3]
//     Runs this checkout's migrations on the previous release's database, without
//     building an image. Runs on pull requests that change migrations.
//
// Data is compared per column by hash, for the columns the old release has. The
// output names the columns that differ, never their values.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  compareVersions,
  parseVersion,
  previousRelease,
} from "../release/lib.mjs";

// Columns a release rewrites on purpose, by the version that does it. Anything
// else that changes during an upgrade fails the check.
const CHANGED_ON_PURPOSE = {
  // "1.3.0": ["clients.name"],
};

const IMAGE = "ghcr.io/timewren/timewren";
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const run = promisify(execFile);
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const migrationsOnly = process.argv.includes("--migrations-only");
const version = migrationsOnly ? undefined : arg("version")?.replace(/^v/, "");
if (!migrationsOnly && !version) {
  console.error("--version or --migrations-only is required");
  process.exit(2);
}

async function publishedTags() {
  const { token } = await (
    await fetch(
      "https://ghcr.io/token?scope=repository:timewren/timewren:pull&service=ghcr.io",
    )
  ).json();
  const tags = [];
  let url = "https://ghcr.io/v2/timewren/timewren/tags/list?n=1000";
  while (url) {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`image tags: ${response.status}`);
    tags.push(...(await response.json()).tags);
    const next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/);
    url = next && new URL(next[1], url).href;
  }
  return tags;
}

const from = arg("from") ?? previousRelease(await publishedTags(), version);
if (!from) {
  console.log("No earlier release is published, so there is nothing to test.");
  process.exit(0);
}

const project = `upgrade-smoke-${randomBytes(4).toString("hex")}`;
const dir = await mkdtemp(path.join(tmpdir(), `${project}-`));
const started = Date.now();
const log = (message) =>
  console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`);
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  log(`${ok ? "OK  " : "FAIL"} ${label}${detail ? ` (${detail})` : ""}`);
};

const stackEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: project,
  TIMETRACK_DIR: dir,
  ENV_FILE: path.join(dir, ".env"),
};
const command = async (file, args, options = {}) =>
  (
    await run(file, args, {
      cwd: dir,
      env: stackEnv,
      maxBuffer: 64 * 1024 * 1024,
      ...options,
    })
  ).stdout.trim();
const compose = (...args) => command("docker", ["compose", ...args]);
const sql = (query) =>
  compose(
    ...["exec", "-T", "db", "psql", "-U", "timetrack", "-d", "timetrack"],
    ...["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", query],
  );

const port = await new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port: free } = server.address();
    server.close(() => resolve(free));
  });
});
const origin = `http://localhost:${port}`;

/** Release files from the public repository, or this checkout's for the target. */
async function stackFile(name, release) {
  if (!release) return readFile(path.join(ROOT, name), "utf8");
  const response = await fetch(
    `https://raw.githubusercontent.com/timewren/timewren/v${release}/${name}`,
  );
  if (!response.ok) throw new Error(`${name} ${release}: ${response.status}`);
  return response.text();
}
async function setImage(image) {
  await writeFile(
    path.join(dir, "docker-compose.override.yml"),
    `services:
  app:
    image: ${image}
    healthcheck: { interval: 3s, retries: 40 }
  cron:
    image: ${image}
  db:
    ports: ["127.0.0.1::5432"]
`,
  );
}
async function setOldRelease() {
  await writeFile(
    path.join(dir, "docker-compose.yml"),
    await stackFile("docker-compose.yml", from),
  );
  await setImage(`${IMAGE}:${from}`);
}
async function setNewRelease() {
  await writeFile(
    path.join(dir, "docker-compose.yml"),
    await stackFile("docker-compose.yml"),
  );
  await setImage(arg("image") ?? `${IMAGE}:${version}`);
}

let cookie = "";
async function call(url, options = {}) {
  const response = await fetch(origin + url, {
    ...options,
    redirect: "manual",
    headers: { origin, cookie, ...options.headers },
  });
  const set = response.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  return response;
}
const post = (url, body) =>
  call(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
async function create(procedure, input) {
  const response = await post(`/api/trpc/${procedure}`, { json: input });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(
      `${procedure}: ${response.status} ${JSON.stringify(body).slice(0, 300)}`,
    );
  }
  return body.result.data.json;
}
async function listStatus(procedure) {
  const input = encodeURIComponent(JSON.stringify({ json: {} }));
  return (await call(`/api/trpc/${procedure}?input=${input}`)).status;
}

const credentials = {
  email: "upgrade-smoke@example.com",
  password: randomBytes(16).toString("hex"),
};
async function checkSignIn(label) {
  cookie = "";
  const response = await post("/api/auth/sign-in/email", credentials);
  check(label, response.ok, String(response.status));
}

const tables = [
  ...["user", "account", "organizations", "clients", "projects"],
  ...["time_entries", "prepaid_packages", "prepaid_usage", "outgoing_webhooks"],
];
const columnsOf = async () =>
  (
    await sql(
      `select table_name || '.' || column_name from information_schema.columns
       where table_schema = 'public' and table_name in (${tables.map((t) => `'${t}'`).join(",")})
       order by 1`,
    )
  ).split("\n");

// Row count per table and one hash per column. A column that is gone is left
// out, so the comparison reports it.
async function snapshot(columns) {
  const present = new Set(await columnsOf());
  const parts = tables.map(
    (t) => `select '${t} rows=' || count(*) from "${t}"`,
  );
  for (const name of columns.filter((c) => present.has(c))) {
    const [table, column] = name.split(".");
    parts.push(
      `select '${name}=' || md5(coalesce(string_agg(coalesce("${column}"::text, '<null>'), '|' order by id::text), '')) from "${table}"`,
    );
  }
  const rows = (await sql(parts.join(" union all "))).split("\n");
  return new Map(rows.map((row) => row.split("=")));
}
const changed = (before, after) =>
  [...before.keys()].filter((key) => before.get(key) !== after.get(key));
async function checkUnchanged(label, before, columns, allowed = []) {
  const names = changed(before, await snapshot(columns)).filter(
    (name) => !allowed.includes(name),
  );
  check(
    label,
    names.length === 0,
    names.length ? `differs: ${names.join(", ")}` : `${before.size} values`,
  );
}

const migrations = async () =>
  Number(await sql("select count(*) from drizzle.__drizzle_migrations"));
const journal = JSON.parse(
  await readFile(path.join(ROOT, "drizzle/meta/_journal.json"), "utf8"),
);

// Decrypts the stored webhook secret inside the app container, with the key the
// container really has, and returns only a hash.
async function decryptedSecretHash() {
  const stored = await sql("select secret from outgoing_webhooks limit 1");
  const code = `
    const c = require("node:crypto");
    const [iv, tag, data] = process.argv[1].replace("enc:v1:", "").split(":").map((p) => Buffer.from(p, "base64"));
    const d = c.createDecipheriv("aes-256-gcm", Buffer.from(process.env.ENCRYPTION_KEY, "hex"), iv);
    d.setAuthTag(tag);
    const plain = Buffer.concat([d.update(data), d.final()]);
    console.log(c.createHash("sha256").update(plain).digest("hex"));`;
  return compose("exec", "-T", "app", "node", "-e", code, "--", stored);
}

try {
  log(`installing ${from}`);
  await setOldRelease();
  const secrets =
    /^(POSTGRES_PASSWORD|BETTER_AUTH_SECRET|ENCRYPTION_KEY|CRON_SECRET)=$/gm;
  const env = (await stackFile(".env.example", from))
    .replace(secrets, (_, key) => `${key}=${randomBytes(32).toString("hex")}`)
    .replace(/^NEXT_PUBLIC_APP_URL=.*/m, `NEXT_PUBLIC_APP_URL=${origin}`);
  await writeFile(
    path.join(dir, ".env"),
    `${env}\nAPP_PORT=${port}\nCOMPOSE_PROJECT_NAME=${project}\n`,
    { mode: 0o600 },
  );
  await compose("up", "-d", "--quiet-pull");

  // --- data through the app's own API ----------------------------------------
  const signUp = await post("/api/auth/sign-up/email", {
    ...credentials,
    name: "Upgrade Smoke",
  });
  check("sign up", signUp.ok, String(signUp.status));
  await checkSignIn("sign in");
  const client = await create("clients.create", { name: "Acme" });
  const work = await create("projects.create", {
    name: "Website",
    clientId: client.id,
    hourlyRate: "500",
  });
  const pack = await create("prepaid.create", {
    clientId: client.id,
    name: "20 hours",
    totalHours: 20,
    hourlyRate: 500,
    purchaseDate: "2026-01-01",
  });
  for (const day of ["01", "02", "03"]) {
    await create("time.create", {
      projectId: work.id,
      clientId: client.id,
      description: `Entry ${day}`,
      startTime: `2026-01-${day}T09:00:00.000Z`,
      endTime: `2026-01-${day}T10:30:00.000Z`,
      date: `2026-01-${day}`,
      hours: 1.5,
      prepaidPackageId: pack.id,
    });
  }
  const webhook = await create("webhooks.create", {
    name: "Smoke",
    url: "https://example.com/hook",
    events: ["time_entry.created"],
  });
  const secretHash = createHash("sha256").update(webhook.secret).digest("hex");
  const columns = await columnsOf();
  const before = await snapshot(columns);
  const migrationsBefore = await migrations();
  // Only the versions this upgrade passes through.
  const allowed = Object.entries(CHANGED_ON_PURPOSE)
    .filter(([v]) => compareVersions(parseVersion(v), parseVersion(from)) > 0)
    .flatMap(([, names]) => names);
  log(`${from} runs with ${migrationsBefore} migrations`);

  if (migrationsOnly) {
    await compose("stop", "app", "cron");
    const address = await compose("port", "db", "5432");
    const password = (await readFile(path.join(dir, ".env"), "utf8")).match(
      /^POSTGRES_PASSWORD=(.*)$/m,
    )[1];
    const migrate = async () => {
      const { stdout, stderr } = await run(
        "npx",
        ["tsx", "scripts/migrate-safe.ts"],
        {
          cwd: ROOT,
          env: {
            ...process.env,
            NODE_ENV: "production",
            DATABASE_URL: `postgresql://timetrack:${password}@${address}/timetrack`,
          },
          maxBuffer: 64 * 1024 * 1024,
          timeout: 120_000,
        },
      );
      return stdout + stderr;
    };
    const statusKey = () =>
      sql(`select string_agg(oid::text || confdeltype::text, ',') from pg_constraint
        where conrelid = 'tasks'::regclass and contype = 'f' and conname like 'tasks_status_id%'`);
    const profileIndex = () =>
      sql(`select indexrelid::text || case when indisunique and indisvalid then ' unique' else ' other' end
        from pg_index where indexrelid = to_regclass('employee_profiles_org_user_idx')`);
    const keyBefore = await statusKey();
    const indexBefore = await profileIndex();
    const output = await migrate();
    check("no schema patch was skipped", !output.includes("Patch warning"));
    check(
      "deleting a task status clears it on its tasks",
      /^\d+n$/.test(keyBefore),
      keyBefore,
    );
    check(
      "a correct key on tasks is left alone",
      (await statusKey()) === keyBefore,
    );
    check(
      "a correct index on employee profiles is left alone",
      / unique$/.test(indexBefore) && (await profileIndex()) === indexBefore,
      indexBefore,
    );

    log("--- interrupted while an index is replaced");
    // The old index without UNIQUE, and a trigger that fails like the lock
    // timeout at the moment the index is gone and the new one is not there yet.
    await sql(`
      drop index employee_profiles_org_user_idx;
      create index employee_profiles_org_user_idx on employee_profiles (organization_id, user_id);
      create function smoke_interrupt() returns event_trigger language plpgsql as $$
      begin
        if to_regclass('employee_profiles_org_user_idx') is null then
          raise exception 'smoke: lock timeout' using errcode = '55P03';
        end if;
      end $$;
      create event trigger smoke_interrupt on ddl_command_start
        when tag in ('CREATE INDEX') execute function smoke_interrupt();`);
    const oldIndex = await profileIndex();
    const interrupted = await migrate().then(
      () => "exit 0",
      (error) => `exit ${error.code}`,
    );
    check(
      "the interruption stops the run",
      interrupted === "exit 75",
      interrupted,
    );
    check(
      "the table keeps its index when the replacement is interrupted",
      oldIndex.endsWith(" other") && (await profileIndex()) === oldIndex,
    );
    await sql(
      "drop event trigger smoke_interrupt; drop function smoke_interrupt()",
    );
    await migrate();
    check(
      "the next start replaces the index",
      / unique$/.test(await profileIndex()),
    );

    log("--- a backup is running: customers do not wait for the migration");
    // Like pg_dump: a read lock that is held until the transaction ends.
    const backup = sql(
      `begin; lock table "user" in access share mode; select pg_sleep(601)`,
    ).catch(() => {});
    const running = `from pg_stat_activity where query like '%pg_sleep(601)%' and pid <> pg_backend_pid()`;
    const until = async (label, query) => {
      for (let i = 0; i < 150; i++) {
        if ((await sql(query)) === "1") return true;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      check(label, false);
      return false;
    };
    await until("the backup is running", `select count(*) ${running}`);
    const busy = migrate();
    busy.catch(() => {});
    await until(
      "the migration waits under its own name",
      `select count(*) from pg_stat_activity
        where application_name = 'timetrack-migrate' and wait_event_type = 'Lock'`,
    );
    const asked = Date.now();
    await sql(`select count(*) from "user"`);
    const waited = Date.now() - asked;
    check("a customer waits at most 10 s", waited < 10_000, `${waited} ms`);
    // 75 = REPAIRS_INTERRUPTED_EXIT_CODE: startup.sh alerts and starts the app.
    const stoppedWaiting = await busy.then(
      () => "exit 0",
      (error) => `exit ${error.code} ${error.stderr}`,
    );
    check(
      "it stops waiting, and the app may start",
      stoppedWaiting.startsWith("exit 75 ") &&
        stoppedWaiting.includes("No migration is missing"),
      stoppedWaiting.split(" ", 2).join(" "),
    );

    const newest = "(select max(created_at) from drizzle.__drizzle_migrations)";
    const move = (by) =>
      sql(
        `update drizzle.__drizzle_migrations set created_at = created_at ${by} where created_at = ${newest}`,
      );
    await move("- 1");
    const failed = await migrate().then(
      () => "",
      (error) => `exit ${error.code} ${error.stderr}`,
    );
    await move("+ 1");
    check(
      "with a migration missing it fails",
      failed.startsWith("exit 1 ") && failed.includes("lock timeout"),
    );
    await sql(`select pg_terminate_backend(pid) ${running}`);
    await backup;
  } else {
    log("backing up with scripts/backup.sh");
    const backups = path.join(dir, "backups");
    await command(path.join(ROOT, "scripts/backup.sh"), ["--out", backups]);
    const backup = path.join(backups, (await readdir(backups))[0]);

    log(
      "--- a migration that fails: the app stops, the old version runs again",
    );
    await setNewRelease();
    await compose("stop", "app", "cron");
    // Only one instance migrates at a time. Holding that lock (MIGRATION_LOCK_KEY
    // in scripts/lib/migration-lock.ts) makes the migration of any release fail.
    const blocker = sql(
      "select pg_advisory_lock(630573001), pg_sleep(600)",
    ).catch(() => {});
    const waiting = `from pg_stat_activity where query like '%pg_sleep(600)%' and pid <> pg_backend_pid()`;
    while ((await sql(`select count(*) ${waiting}`)) !== "1") {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const envFile = path.join(dir, ".env");
    const originalEnv = await readFile(envFile, "utf8");
    await writeFile(envFile, `${originalEnv}MIGRATION_LOCK_TIMEOUT_MS=1000\n`);
    const up = await compose("up", "-d", "--quiet-pull").then(
      () => 0,
      (error) => error.code,
    );
    await writeFile(envFile, originalEnv);
    check("docker compose up fails", up !== 0, `exit ${up}`);
    const failed = await compose("logs", "--no-log-prefix", "app");
    check("the log says what to do", failed.includes("MIGRATION_FAILURE=stop"));
    await compose("stop", "app", "cron");
    await sql(`select pg_terminate_backend(pid) ${waiting}`);
    await blocker;
    check(
      "no migration was recorded",
      (await migrations()) === migrationsBefore,
    );
    await setOldRelease();
    await compose("up", "-d");
    await checkSignIn(`sign in on ${from} again`);
    await checkUnchanged("data unchanged", before, columns, [
      // Signing in may touch the user's row.
      "user.updated_at",
    ]);
    const settled = await snapshot(columns);

    log(`--- upgrade to ${version}`);
    await setNewRelease();
    await compose("up", "-d");
    check(
      "old session still valid",
      (await listStatus("clients.list")) === 200,
    );
    for (const name of ["projects", "time", "prepaid"]) {
      const status = await listStatus(`${name}.list`);
      check(`${name}.list`, status === 200, String(status));
    }
    check(
      "ENCRYPTION_KEY still decrypts",
      (await decryptedSecretHash()) === secretHash,
    );
    await checkUnchanged("data unchanged", settled, columns, allowed);
    await checkSignIn("sign in after the upgrade");
    check(
      "all migrations recorded",
      (await migrations()) === journal.entries.length,
      `${await migrations()}/${journal.entries.length}`,
    );

    log("--- roll back with scripts/restore.sh");
    // Work done after the backup. Without it a restore that did nothing would
    // look the same as one that worked.
    await sql(`
      update "user" set name = 'after backup';
      update organizations set name = 'after backup';
      update time_entries set hours = hours + 1;
      update prepaid_packages set used_hours = used_hours + 3;`);
    const edited = changed(before, await snapshot(columns));
    check("the edits are detected", edited.length >= 4);
    await setOldRelease();
    await command(path.join(ROOT, "scripts/restore.sh"), [
      ...["--yes", "--force", "--skip-start", backup],
    ]);
    await checkUnchanged("data equals the backup", before, columns);
    await compose("up", "-d");
    await checkSignIn(`sign in on ${from} after the rollback`);
  }

  if (migrationsOnly) {
    await checkUnchanged("data unchanged", before, columns, allowed);
    check(
      "all migrations recorded",
      (await migrations()) === journal.entries.length,
      `${await migrations()}/${journal.entries.length}`,
    );
  }
} catch (error) {
  failures++;
  const detail = [error.stack ?? error, error.stdout, error.stderr]
    .filter(Boolean)
    .map((text) => String(text).slice(-1500));
  log(`ABORTED ${detail.join("\n")}`);
} finally {
  try {
    await compose("down", "-v", "--remove-orphans");
    await rm(dir, { recursive: true });
  } catch (error) {
    failures++;
    log(`CLEANUP FAILED for ${project} in ${dir}: ${error.stderr ?? error}`);
  }
}
log(failures ? `${failures} failed check(s)` : "all checks passed");
process.exitCode = failures ? 1 : 0;
