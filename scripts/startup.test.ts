import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPAIRS_INTERRUPTED_EXIT_CODE } from "./lib/migration-lock";

// Runs the image's start script with a fake `node` that records its calls.
const SCRIPT = resolve(__dirname, "startup.sh");
const MIGRATE = "scripts/runtime/migrate-safe.mjs";
const NOTIFY = "scripts/notify-migration-failure.mjs";

let dir: string;

function fakeNode({ migrateExit = 0, migrateBody = "" } = {}) {
  writeFileSync(
    join(dir, "bin/node"),
    `#!/bin/sh
echo "$@" >> "${join(dir, "calls.log")}"
case "$1" in
  ${MIGRATE}) echo "migration output"; ${migrateBody}
    echo "last line" >&2; exit ${migrateExit} ;;
esac
`,
  );
  chmodSync(join(dir, "bin/node"), 0o755);
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    TMPDIR: dir,
    DATABASE_URL: "postgresql://x",
    BETTER_AUTH_SECRET: "x",
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    ENCRYPTION_KEY: "ab".repeat(32),
    MIGRATE_ON_START: "1",
    ...extra,
  };
}

const run = (extra?: Record<string, string>) =>
  spawnSync("sh", [SCRIPT], { cwd: dir, env: env(extra), encoding: "utf8" });

const calls = () =>
  existsSync(join(dir, "calls.log"))
    ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n")
    : [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "startup-test-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "scripts/runtime"), { recursive: true });
  writeFileSync(join(dir, MIGRATE), "");
  fakeNode();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("scripts/startup.sh", () => {
  it("migrates and starts the server", () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("migration output");
    expect(result.stdout).toContain("last line");
    expect(calls()).toEqual([MIGRATE, "server.js"]);
  });

  it.each<Record<string, string>>([{}, { MIGRATION_FAILURE: "continue" }])(
    "alerts and starts the server after a failed migration with %j",
    (extra) => {
      fakeNode({ migrateExit: 3 });
      expect(run(extra).status).toBe(0);
      expect(calls()[1]).toMatch(new RegExp(`^${NOTIFY} 3 `));
      expect(calls().at(-1)).toBe("server.js");
    },
  );

  it("stops after a failed migration with MIGRATION_FAILURE=stop", () => {
    fakeNode({ migrateExit: 3 });
    const result = run({ MIGRATION_FAILURE: "stop" });
    expect(result.status).toBe(1);
    expect(calls()).not.toContain("server.js");
    // The way out is in the log: earlier version, or start anyway.
    expect(result.stdout).toContain("TIMEWREN_VERSION");
    expect(result.stdout).toContain("MIGRATION_FAILURE=continue");
    // Without it the app can stay unhealthy, and cron waits for a healthy app.
    expect(result.stdout).toContain("HEALTH_SCHEMA_CHECK=off");
  });

  it.each(["stop", "continue"])(
    "alerts and starts the server when only repairs were interrupted with MIGRATION_FAILURE=%s",
    (MIGRATION_FAILURE) => {
      fakeNode({ migrateExit: REPAIRS_INTERRUPTED_EXIT_CODE });
      const result = run({ MIGRATION_FAILURE });
      expect(result.status).toBe(0);
      expect(calls()[1]).toMatch(
        new RegExp(`^${NOTIFY} ${REPAIRS_INTERRUPTED_EXIT_CODE} `),
      );
      expect(calls().at(-1)).toBe("server.js");
      expect(result.stdout).toContain("No migration is missing");
      expect(result.stdout).not.toContain("The app does not start");
    },
  );

  it("alerts once while a stopped container restarts, and again after a success", () => {
    const alerts = () => calls().filter((c) => c.startsWith(NOTIFY)).length;
    fakeNode({ migrateExit: 3 });
    run({ MIGRATION_FAILURE: "stop" });
    run({ MIGRATION_FAILURE: "stop" });
    expect(alerts()).toBe(1);
    fakeNode();
    run({ MIGRATION_FAILURE: "stop" });
    fakeNode({ migrateExit: 3 });
    run({ MIGRATION_FAILURE: "stop" });
    expect(alerts()).toBe(2);
  });

  it("shows migration output while the migration runs", async () => {
    fakeNode({
      migrateBody: `while [ ! -e "${join(dir, "go")}" ]; do sleep 0.05; done`,
    });
    const child = spawn("sh", [SCRIPT], { cwd: dir, env: env() });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    const exit = new Promise((done) => child.on("exit", done));
    try {
      await expect
        .poll(() => output, { timeout: 5_000 })
        .toContain("migration output");
      expect(output).not.toContain("last line");
    } finally {
      writeFileSync(join(dir, "go"), "");
      await exit;
    }
  });

  it.each(["short", "zz".repeat(32), "ab".repeat(33)])(
    "warns about an unusable ENCRYPTION_KEY without printing it (%s)",
    (key) => {
      const result = run({ ENCRYPTION_KEY: key });
      expect(result.status).toBe(0);
      const output = result.stdout + result.stderr;
      expect(output).toContain("ENCRYPTION_KEY");
      expect(output).not.toContain(key);
    },
  );

  it("does not warn about a valid ENCRYPTION_KEY", () => {
    expect(run().stdout).not.toContain("ENCRYPTION_KEY");
  });
});
