import { spawnSync } from "node:child_process";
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

// Runs upgrade.sh from 1.2.3 against a fake docker and curl. The real upgrade
// between published images is covered by scripts/ci/upgrade-smoke.mjs.
const SCRIPT = resolve(__dirname, "upgrade.sh");
const ENV =
  "POSTGRES_PASSWORD=a\nTIMEWREN_VERSION=1.2.3\n# my own note\nAPP_PORT=3001";

let dir: string;
let tools: string;

const file = (name: string) => readFileSync(join(dir, name), "utf8");
const tool = (name: string) =>
  existsSync(join(tools, name)) ? readFileSync(join(tools, name), "utf8") : "";

type Fake = {
  /**
   * Container status after the switch to 1.3.0 (the old version is healthy).
   * Several words are the answers to one check after the other.
   */
  health?: string;
  /** 1.3.0 records its migrations before it stops. */
  migrated?: boolean;
  /** 1.3.0 is still migrating and commits just before it is stopped. */
  commitsWhenStopped?: boolean;
  stopFails?: boolean;
  appLog?: string;
  pullFails?: boolean;
  backupFails?: boolean;
};

function fake({
  health = "healthy",
  migrated = health.endsWith(" healthy") || health === "healthy",
  commitsWhenStopped = false,
  stopFails = false,
  appLog = "",
  pullFails = false,
  backupFails = false,
}: Fake = {}) {
  const pinned = `$(sed -n 's/^TIMEWREN_VERSION=//p' .env)`;
  writeFileSync(
    join(tools, "docker"),
    `#!/bin/sh
echo "$@" >> "${tools}/docker.log"
case "$1 $2" in
  "inspect -f")
    case "$3" in
      *Config.Env*) echo "APP_VERSION=1.2.3-abc1234" ;;
      *)
        if [ "${pinned}" = 1.2.3 ]; then echo healthy; exit; fi
        echo x >> "${tools}/checks"
        set -- ${health}
        n=$(wc -l < "${tools}/checks")
        while [ "$n" -gt 1 ] && [ $# -gt 1 ]; do shift; n=$((n - 1)); done
        echo "$1" ;;
    esac ;;
  "compose ps") echo container ;;
  "compose pull") echo "pull $TIMEWREN_VERSION" >> "${tools}/docker.log"; ${pullFails ? "exit 1" : ":"} ;;
  "compose stop") if [ "$3" = app ]; then : > "${tools}/stopped"; ${stopFails ? "exit 1" : ":"}; fi ;;
  "compose exec") if ${commitsWhenStopped} && [ -e "${tools}/stopped" ]; then echo 12; elif ${migrated} && [ "${pinned}" = 1.3.0 ]; then echo 12; else echo 10; fi ;;
  "compose logs") echo "${appLog}" ;;
  "compose up") echo "up with ${pinned}" >> "${tools}/docker.log" ;;
esac
`,
  );
  writeFileSync(
    join(tools, "curl"),
    `#!/bin/sh
echo "$2" >> "${tools}/curl.log"
case "$2" in
  */releases/latest) echo '{"tag_name": "v1.3.0"}' ;;
  */v1.2.3/docker-compose.yml) echo "name: old" > "$4" ;;
  */v1.3.0/docker-compose.yml) echo "name: new" > "$4" ;;
  */v1.3.0/.env.example) echo "NEW=" > "$4" ;;
  */v1.3.0/scripts/backup.sh) echo 'echo "backup of $TIMETRACK_DIR with $(cat "$TIMETRACK_DIR/docker-compose.yml")" >> "${tools}/docker.log"; ${backupFails ? "exit 1" : ""}' > "$4" ;;
  */v1.3.0/scripts/lib/backup-common.sh) : > "$4" ;;
  *) exit 22 ;;
esac
`,
  );
  writeFileSync(join(tools, "sleep"), "#!/bin/sh\n");
  chmodSync(join(tools, "sleep"), 0o755);
  chmodSync(join(tools, "docker"), 0o755);
  chmodSync(join(tools, "curl"), 0o755);
}

const options = () => ({
  cwd: dir,
  encoding: "utf8" as const,
  timeout: 60_000,
  env: {
    NODE_ENV: "test" as const,
    PATH: `${tools}:${process.env.PATH}`,
    HOME: dir,
  },
});
const run = (...args: string[]) =>
  spawnSync("bash", [SCRIPT, ...args], options());

function expectUnchanged() {
  expect(file(".env")).toBe(ENV);
  expect(file("docker-compose.yml")).toBe("name: old\n");
  expect(file(".timewren-release")).toBe("1.2.3\n");
}

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "upgrade-test-"));
  dir = join(root, "stack");
  tools = join(root, "bin");
  mkdirSync(dir);
  mkdirSync(tools);
  writeFileSync(join(dir, ".env"), ENV);
  writeFileSync(join(dir, "docker-compose.yml"), "name: old\n");
  writeFileSync(join(dir, ".timewren-release"), "1.2.3\n");
  fake();
});

afterEach(() => rmSync(resolve(dir, ".."), { recursive: true, force: true }));

describe("scripts/upgrade.sh", () => {
  it.each([[[]], [["--version", "1.3.0"]], [["--version", "v1.3.0"]]])(
    "backs up, switches files and version, and starts (%j)",
    (args) => {
      const result = run(...args);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(file(".env")).toBe(
        ENV.replace("TIMEWREN_VERSION=1.2.3", "TIMEWREN_VERSION=1.3.0"),
      );
      expect(file("docker-compose.yml")).toBe("name: new\n");
      expect(file(".timewren-release")).toBe("1.3.0\n");
      const log = tool("docker.log");
      expect(log).toContain("pull 1.3.0");
      // The backup sees the instance before anything has changed.
      expect(log).toContain(`backup of ${dir} with name: old`);
      expect(log.indexOf("backup of")).toBeLessThan(log.indexOf("compose up"));
      expect(log).toContain("up with 1.3.0");
    },
  );

  it("works when piped to bash", () => {
    const result = spawnSync("bash", ["-s", "--", "--version", "1.3.0"], {
      ...options(),
      input: readFileSync(SCRIPT, "utf8"),
    });
    expect(result.status).toBe(0);
    expect(file(".env")).toContain("TIMEWREN_VERSION=1.3.0");
  });

  it("adds the version line when .env has none", () => {
    writeFileSync(join(dir, ".env"), "APP_PORT=3001");
    // The fake decides by the pinned version, so a missing one is the old one.
    expect(run().status).toBe(0);
    expect(file(".env")).toBe("APP_PORT=3001\nTIMEWREN_VERSION=1.3.0\n");
  });

  it.each([
    ["the image cannot be pulled", { pullFails: true }],
    ["the backup fails", { backupFails: true }],
  ])("changes nothing when %s", (_, options) => {
    fake(options);
    expect(run().status).not.toBe(0);
    expectUnchanged();
    expect(tool("docker.log")).not.toContain("compose up");
  });

  it("changes nothing when the release does not exist", () => {
    const result = run("--version", "9.9.9");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("9.9.9");
    expectUnchanged();
  });

  it("does not overwrite an edited Compose file, and can keep it", () => {
    writeFileSync(join(dir, "docker-compose.yml"), "name: mine\n");
    const stopped = run();
    expect(stopped.status).not.toBe(0);
    expect(stopped.stderr).toContain("--keep-compose");
    expect(file(".env")).toBe(ENV);
    expect(run("--keep-compose").status).toBe(0);
    expect(file("docker-compose.yml")).toBe("name: mine\n");
    expect(file(".env")).toContain("TIMEWREN_VERSION=1.3.0");
  });

  it.each([
    ["does not start", { health: "restarting" }],
    [
      "starts after a failed migration",
      { migrated: false, appLog: "Migration exited with code: 1" },
    ],
  ])("goes back when the new version %s", (_, options) => {
    fake(options);
    const result = run();
    expect(result.status).toBe(1);
    expectUnchanged();
    expect(tool("docker.log").trim()).toMatch(/up with 1\.2\.3$/m);
  });

  it("does not start the old version on an upgraded database", () => {
    fake({ health: "restarting", migrated: true });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("rolling-back");
    expect(file(".env")).toContain("TIMEWREN_VERSION=1.3.0");
    expect(tool("docker.log")).not.toContain("up with 1.2.3");
  });

  it("keeps waiting while a running container is unhealthy", () => {
    // Docker reports this when a migration outlasts the health check's own limit.
    fake({ health: "starting unhealthy unhealthy healthy" });
    const result = run();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(file(".env")).toContain("TIMEWREN_VERSION=1.3.0");
  });

  it("goes back when the app is still unhealthy at the time limit", () => {
    fake({ health: "unhealthy" });
    const result = run("--timeout", "0");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("last status: unhealthy");
    expectUnchanged();
  });

  it("does not wait for an unhealthy app whose migration has failed", () => {
    fake({ health: "unhealthy", appLog: "Migration exited with code: 1" });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("migration failed");
    expectUnchanged();
  });

  it("stops the app before it decides whether the database was upgraded", () => {
    fake({ health: "starting", commitsWhenStopped: true });
    const result = run("--timeout", "0");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("rolling-back");
    expect(file(".env")).toContain("TIMEWREN_VERSION=1.3.0");
    expect(tool("docker.log")).not.toContain("up with 1.2.3");
  });

  it("does not start the old version when the new one cannot be stopped", () => {
    fake({ health: "restarting", stopFails: true });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not stop");
    expect(tool("docker.log")).not.toContain("up with 1.2.3");
  });

  it("refuses to go to an older version and does nothing for the same one", () => {
    expect(run("--version", "1.2.2").status).not.toBe(0);
    expect(run("--version", "1.2.3").status).toBe(0);
    expectUnchanged();
    expect(tool("docker.log")).not.toContain("compose pull");
  });
});
