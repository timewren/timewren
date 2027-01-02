import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  artifactName,
  decideRelease,
  planPull,
  releaseTree,
  repository,
} from "./auto.mjs";
import {
  isReleasedPath,
  movingTags,
  needsMaintainer,
  nextVersion,
  notes,
  releaseChangelog,
} from "./auto-lib.mjs";
import { checkPublicVersion, checkRelease } from "./lib.mjs";

const REPO = "timewren/timewren";
const ROOT = process.cwd();
const NOW = new Date("2027-01-03T18:00:00Z");

const head = "# Changelog\n\nIntro.\n\n## [Unreleased]\n\n";
const section = (version: string, text: string) =>
  `## [${version}] - 2027-01-01\n\n### Fixed\n\n- ${text}\n`;

describe("versions", () => {
  it("is one patch above the highest published anywhere", () => {
    expect(nextVersion(["v0.48.0", "v0.49.0", "latest", "0.49"])).toBe(
      "0.49.1",
    );
    expect(nextVersion(["v0.49.9", "0.49.10", "v0.50.0-rc.1"])).toBe("0.49.11");
    expect(nextVersion(["v0.49.1", "v0.50.0"])).toBe("0.50.1");
    expect(() => nextVersion(["latest"])).toThrow();
  });

  it("only ever moves the moving image tags up", () => {
    expect(movingTags("0.49.1", ["v0.49.0", "v0.49.1"])).toEqual([
      "0.49",
      "latest",
    ]);
    expect(movingTags("0.49.2", ["v0.49.1", "v0.50.0"])).toEqual(["0.49"]);
    expect(movingTags("0.49.1", ["v0.49.2", "v0.50.0"])).toEqual([]);
    expect(movingTags("0.50.0-rc.1", ["v0.49.1"])).toEqual([]);
  });

  it("refuses a source version that the public line has passed or used", () => {
    const versions = ["v0.49.0", "v0.49.1"];
    const check = (version: string, automatic = false) =>
      checkPublicVersion(version, { versions, automatic }).length;
    expect(check("0.50.0")).toBe(0);
    expect(check("0.49.2")).toBe(0);
    expect(check("0.49.0")).toBe(0); // out, and still on main
    expect(check("0.48.1")).toBe(1);
    expect(check("0.49.1", true)).toBe(1);
    expect(
      checkPublicVersion("0.50.0", { versions: [], automatic: false }),
    ).toHaveLength(1);
  });
});

describe("paths", () => {
  it.each([
    ["docs/self-hosting.md", false],
    ["README.md", false],
    ["CHANGELOG.md", false],
    ["desktop/package.json", false],
    [".github/workflows/ci.yml", false],
    ["src/lib/tax.test.ts", false],
    ["src/lib/tax.ts", true],
    ["content/docs/install.md", true],
    ["package-lock.json", true],
    ["docker-compose.yml", true],
  ])("%s is part of a release: %s", (path, expected) => {
    expect(isReleasedPath(path)).toBe(expected);
  });

  it.each([
    ["drizzle/0200_x.sql", true],
    ["drizzle/meta/_journal.json", true],
    ["scripts/startup.sh", true],
    ["scripts/migrate-safe.ts", true],
    ["docker-compose.caddy.yml", true],
    [".env.example", true],
    ["Dockerfile", true],
    ["src/lib/db/schema.ts", false],
    ["package.json", false],
  ])("%s needs a maintainer: %s", (path, expected) => {
    expect(needsMaintainer(path)).toBe(expected);
  });
});

describe("changelog and notes", () => {
  const previousChangelog = `${head}## [0.49.1] - 2027-01-02\n\n### Fixed\n\n- One.\n\n${section("0.49.0", "Old.")}`;
  const changelog = `${head}### Added\n\n### Fixed\n\n- One.\n- Two, thanks to @someone.\n  With a second line.\n- Cloud: three.\n\n${section("0.49.0", "Old.")}`;
  const released = releaseChangelog(changelog, previousChangelog, {
    version: "0.49.2",
    date: "2027-01-03",
  });

  it("does not repeat what the last automatic release had", () => {
    expect(released.match(/- One\./g)).toHaveLength(1);
    expect(released.match(/^## .*/gm)).toEqual([
      "## [Unreleased]",
      "## [0.49.2] - 2027-01-03",
      "## [0.49.1] - 2027-01-02",
      "## [0.49.0] - 2027-01-01",
    ]);
    expect(released).toContain("With a second line.");
    expect(
      checkRelease({
        pkgVersion: "0.49.2",
        changelog: released,
        tags: ["v0.49.2"],
        requireTag: true,
        automatic: true,
      }),
    ).toEqual([]);
  });

  it("mentions nobody and keeps markup out of titles", () => {
    const text = notes({
      changelog,
      previousChangelog,
      version: "0.49.2",
      previous: "0.49.1",
      pulls: [
        { number: 7, title: "Fix @team <img src=x>\n# [a](b)", author: "ann" },
      ],
    });
    expect(text).not.toMatch(/(^|\s)@/);
    expect(text).not.toContain("Cloud:");
    expect(text).toContain(
      "- Fix team \\<img src=x\\> \\# \\[a\\](b) (#7), by ann",
    );
  });
});

// --- a real repository with a fake GitHub ---------------------------------------

describe("decisions", () => {
  const dirs: string[] = [];
  let dir = "";
  type Pull = {
    number: number;
    title: string;
    state: string;
    merged_at: string | null;
    merge_commit_sha: string | null;
    user: { login: string; type: string };
    base: { ref: string };
    head: { sha: string };
    files: string[];
    checks: Record<string, string>;
  };
  let pulls: Pull[] = [];
  let releases: string[] = [];
  let images: string[] = [];
  let runs: Record<string, object[]> = {};

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const packages = (version: string) => {
    write("package.json", `{\n  "name": "t",\n  "version": "${version}"\n}\n`);
    write(
      "package-lock.json",
      `{\n  "version": "${version}",\n  "packages": {\n    "": {\n      "version": "${version}"\n    },\n    "node_modules/x": {\n      "version": "9.9.9"\n    }\n  }\n}\n`,
    );
  };
  const sync = (path = "src/synced.ts") => {
    write(path, `${Math.random()}`);
    return commit(
      `Sync from source repository\n\nSource-Commit: ${"a".repeat(40)}`,
    );
  };
  /** Opens a pull request; merge() merges it. */
  const open = (
    number: number,
    files: Record<string, string>,
    checks: Record<string, string> = {
      "Source checks": "success",
      DCO: "success",
    },
  ) => {
    git("switch", "-q", "-c", `pr-${number}`, "main");
    for (const [path, text] of Object.entries(files)) write(path, text);
    const sha = commit(`work ${number}`);
    git("switch", "-q", "main");
    const pull: Pull = {
      number,
      title: `Title ${number}`,
      state: "open",
      merged_at: null,
      merge_commit_sha: null,
      user: { login: "ann", type: "User" },
      base: { ref: "main" },
      head: { sha },
      files: Object.keys(files),
      checks,
    };
    pulls.push(pull);
    return pull;
  };
  const merge = (pull: Pull) => {
    git(
      ...["merge", "-q", "--no-ff", `pr-${pull.number}`],
      ...["-m", `Merge pull request #${pull.number} from x/y`],
    );
    pull.state = "closed";
    pull.merged_at = "2027-01-03";
    pull.merge_commit_sha = git("rev-parse", "HEAD");
    return pull.merge_commit_sha;
  };
  const trustedRun = (id: number) => ({
    id,
    path: ".github/workflows/prepare-release.yml",
    event: "workflow_dispatch",
    head_branch: "main",
    head_repository: { full_name: REPO },
    repository: { full_name: REPO },
    status: "completed",
    conclusion: "success",
  });
  const store = (tree: string, run: object) => {
    for (const arch of ["amd64", "arm64"])
      runs[artifactName(tree, arch)] = [
        ...(runs[artifactName(tree, arch)] ?? []),
        run,
      ];
  };
  const api = {
    releases: async () => releases,
    imageTags: async () => images,
    merged: async () => pulls.filter((p) => p.merged_at),
    pullOf: async () => [],
    pull: async (n: number) => pulls.find((p) => p.number === n),
    paths: async (n: number) => pulls.find((p) => p.number === n)?.files ?? [],
    checks: async (sha: string) =>
      pulls.find((p) => p.head.sha === sha)?.checks ?? {},
    artifactRuns: async (name: string) => runs[name] ?? [],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the result is checked field by field
  const decide = async (now = NOW): Promise<any> =>
    decideRelease(api, { sha: git("rev-parse", "main"), now });
  /** What publish.sh does to Git. */
  // biome-ignore lint/suspicious/noExplicitAny: as above
  const tagRelease = (plan: any) => {
    const made = git(
      ...["commit-tree", plan.tree, "-p", plan.base],
      ...["-m", `Release\n\nAutomatic-Release: ${plan.base}`],
    );
    git("tag", "-a", `v${plan.version}`, "-m", "x", made);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "auto-release-"));
    dirs.push(dir);
    repository.dir = dir;
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.com");
    git("config", "commit.gpgsign", "false");
    packages("0.49.0");
    write("CHANGELOG.md", `${head}${section("0.49.0", "Old.")}`);
    write("src/app.ts", "1");
    commit("Sync v0.49.0 from the source repository");
    git("tag", "-a", "v0.49.0", "-m", "x");
    pulls = [];
    releases = ["v0.49.0"];
    images = ["0.49.0", "v0.49.0", "0.49", "latest"];
    runs = {};
  });
  afterAll(() => {
    repository.dir = ROOT;
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it("releases the first merged pull request as the next patch", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    const plan = await decide();
    expect(plan).toMatchObject({
      action: "release",
      version: "0.49.1",
      previous: "0.49.0",
      prepared: null,
      pulls: [{ number: 1, title: "Title 1", author: "ann" }],
    });
    const show = (path: string) => git("show", `${plan.tree}:${path}`);
    expect(JSON.parse(show("package.json")).version).toBe("0.49.1");
    const lock = JSON.parse(show("package-lock.json"));
    expect([lock.version, lock.packages[""].version]).toEqual([
      "0.49.1",
      "0.49.1",
    ]);
    expect(lock.packages["node_modules/x"].version).toBe("9.9.9");
    expect(show("src/app.ts")).toBe("2");
  });

  it("makes no release for a sync, documentation or a commit without a pull request", async () => {
    sync();
    expect((await decide()).action).toBe("none");
    merge(open(1, { "docs/a.md": "x", "desktop/b.ts": "x" }));
    expect((await decide()).action).toBe("none");
    write("src/app.ts", "3");
    commit("Pushed by hand");
    expect((await decide()).action).toBe("none");
  });

  it("includes synced changes in the next release", async () => {
    sync();
    merge(open(1, { "src/app.ts": "2" }));
    const plan = await decide();
    expect(plan.action).toBe("release");
    expect(git("ls-tree", "-r", "--name-only", plan.tree)).toContain(
      "src/synced.ts",
    );
  });

  it("covers two merges once, whichever run comes first", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    merge(open(2, { "src/b.ts": "2" }));
    const plan = await decide();
    expect(plan.pulls.map((p: { number: number }) => p.number)).toEqual([1, 2]);
    tagRelease(plan);
    releases.push("v0.49.1");
    expect((await decide()).action).toBe("none");
  });

  it("gives a merge during a release its own version", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    const first = await decide();
    merge(open(2, { "src/b.ts": "2" }));
    tagRelease(first);
    releases.push("v0.49.1");
    expect(await decide()).toMatchObject({
      version: "0.49.2",
      previous: "0.49.1",
      pulls: [{ number: 2 }],
    });
  });

  it("finishes a half-made version under the same number", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    const first = await decide();
    tagRelease(first);
    // Another merge, and another day.
    merge(open(2, { "src/b.ts": "2" }));
    const again = await decide(new Date("2027-01-05T10:00:00Z"));
    expect(again).toMatchObject({
      action: "finish",
      version: "0.49.1",
      base: first.base,
      previous: "0.49.0",
      date: first.date,
      tree: first.tree,
      pulls: [{ number: 1 }],
    });
    expect(releaseTree(again)).toBe(first.tree);
  });

  it("waits for a version from the source repository", async () => {
    packages("0.50.0");
    write(
      "CHANGELOG.md",
      `${head}${section("0.50.0", "New.")}\n${section("0.49.0", "Old.")}`,
    );
    commit("Sync from source repository");
    merge(open(1, { "src/app.ts": "2" }));
    expect((await decide()).action).toBe("wait");

    // Tagged by hand on the commit before the merge, and still building.
    git("tag", "-a", "v0.50.0", "-m", "x", "HEAD^1");
    expect((await decide()).action).toBe("wait");
    releases.push("v0.50.0");
    expect(await decide()).toMatchObject({
      action: "release",
      version: "0.50.1",
    });
  });

  it("never goes below a version that main does not know about", async () => {
    git("switch", "-q", "-c", "beside");
    write("src/other.ts", "x");
    commit("Sync v0.51.0 from the source repository");
    git("tag", "-a", "v0.51.0", "-m", "x");
    git("switch", "-q", "main");
    releases.push("v0.51.0");
    merge(open(1, { "src/app.ts": "2" }));
    expect((await decide()).version).toBe("0.51.1");
    images.push("0.51.1");
    expect((await decide()).version).toBe("0.51.2");
  });

  it.each([
    ["a red check", { "Source checks": "failure", DCO: "success" }],
    ["a missing check", { DCO: "success" }],
    ["a cancelled check", { "Source checks": "cancelled", DCO: "success" }],
  ])("stops after %s", async (_, checks) => {
    merge(
      open(
        1,
        { "src/app.ts": "2" },
        checks as unknown as Record<string, string>,
      ),
    );
    expect((await decide()).action).toBe("stop");
  });

  it("stops for breaking changes and for synced migrations", async () => {
    sync("drizzle/0200_new.sql");
    const pull = open(1, { "src/app.ts": "2" });
    merge(pull);
    const decision = await decide();
    expect(decision.action).toBe("stop");
    expect(decision.reason).toContain("drizzle/0200_new.sql");

    // Released by a maintainer: the next pull request is fine.
    git("tag", "-a", "v0.50.0", "-m", "x");
    releases.push("v0.50.0");
    merge(open(2, { "src/b.ts": "2" }));
    expect((await decide()).action).toBe("release");

    merge(
      open(3, {
        "src/c.ts": "1",
        "CHANGELOG.md": `${head}### Breaking\n\n- Gone.\n\n### Migration\n\n- Do this.\n\n${section("0.49.0", "Old.")}`,
      }),
    );
    expect((await decide()).action).toBe("stop");
  });

  it("uses images prepared before the merge only for the same files", async () => {
    const pull = open(1, { "src/app.ts": "2" });
    const prepare = () =>
      planPull(api, {
        sha: git("rev-parse", "main"),
        pr: 1,
        head: pull.head.sha,
        now: new Date("2027-01-02T23:00:00Z"),
        // biome-ignore lint/suspicious/noExplicitAny: as above
      }) as Promise<any>;
    store((await prepare()).tree, trustedRun(11));
    sync(); // main moves: the prepared files are no longer the merged ones
    const fresh = await prepare();
    git("tag", "before");
    merge(pull);
    expect((await decide()).prepared).toBe(null);
    store(fresh.tree, trustedRun(12));
    // Prepared the day before: same files, same date in the changelog.
    expect(await decide()).toMatchObject({ prepared: 12, tree: fresh.tree });
  });

  it("gives the same files as the prepared ones after a squash merge", async () => {
    const pull = open(1, { "src/app.ts": "2" });
    const plan = (await planPull(api, {
      sha: git("rev-parse", "main"),
      pr: 1,
      head: pull.head.sha,
      now: NOW,
      // biome-ignore lint/suspicious/noExplicitAny: as above
    })) as any;
    git("merge", "-q", "--squash", "pr-1");
    Object.assign(pull, {
      merged_at: "x",
      merge_commit_sha: commit("Title 1 (#1)"),
    });
    expect((await decide()).tree).toBe(plan.tree);
  });

  it.each([
    ["from a pull request", { event: "pull_request" }],
    ["from a fork", { head_repository: { full_name: "x/timewren" } }],
    ["from another branch", { head_branch: "evil" }],
    ["from another workflow", { path: ".github/workflows/ci.yml" }],
    ["that failed", { conclusion: "failure" }],
    ["that is not done", { status: "in_progress", conclusion: null }],
  ])("ignores images from a run %s", async (_, change) => {
    merge(open(1, { "src/app.ts": "2" }));
    const { tree } = await decide();
    store(tree, { ...trustedRun(13), ...change });
    expect((await decide()).prepared).toBe(null);
  });

  it("prepares only the commit that was reviewed", async () => {
    open(1, { "src/app.ts": "2" });
    await expect(
      planPull(api, {
        sha: git("rev-parse", "main"),
        pr: 1,
        head: "b".repeat(40),
      }),
    ).rejects.toThrow();
  });

  // --- publish.sh with stand-ins for the registry and GitHub ---------------------

  describe("publish.sh", () => {
    // biome-ignore lint/suspicious/noExplicitAny: as above
    const publish = (plan: any, env: Record<string, string> = {}) => {
      const bin = join(dir, "../", `${dir.split("/").pop()}-bin`);
      if (!dirs.includes(bin)) {
        dirs.push(bin);
        mkdirSync(join(bin, "images"), { recursive: true });
        const script = (name: string, body: string) => {
          writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}`);
          chmodSync(join(bin, name), 0o755);
        };
        script(
          "skopeo",
          `if [ "$1" = inspect ]; then
  arch=\${!#}
  echo "{\\"architecture\\":\\"$arch\\",\\"config\\":{\\"Env\\":[\\"APP_VERSION=$FAKE_VERSION\\"]}}"
else echo "skopeo \${!#}" >> "$LOG"; fi`,
        );
        // Tags are files that hold the digests they point at.
        script(
          "docker",
          `shift 2; what=$1; shift
if [ "$what" = create ]; then
  [ "\${FAIL_AT:-}" != image-tags ] || exit 1
  ref=$2; shift 2
  printf '%s\\n' "$@" > "$TAGS/$(tr '/:' '__' <<< "$ref")"; echo "tag $ref" >> "$LOG"
else
  raw=; [ "$1" != --raw ] || { raw=1; shift; }
  case $1 in
    *@sha256:*) echo "{\\"manifests\\":[{\\"digest\\":\\"\${1#*@}\\"}]}" ;;
    *) cat "$TAGS/$(tr '/:' '__' <<< "$1")" 2>/dev/null || { echo "$1: not found" >&2; exit 1; } ;;
  esac
fi`,
        );
        script(
          "gh",
          `[ "$2" = create ] && echo "release $3 \${!#}" >> "$LOG" || exit 1`,
        );
        for (const arch of ["amd64", "arm64"]) {
          const digest = `sha256:${(arch === "amd64" ? "1" : "2").repeat(64)}`;
          writeFileSync(
            join(bin, "index.json"),
            JSON.stringify({ manifests: [{ digest }] }),
          );
          execFileSync("tar", [
            ...["-cf", join(bin, "images", `${arch}.tar`)],
            ...["-C", bin, "index.json"],
          ]);
        }
        mkdirSync(join(bin, "tags"));
        execFileSync("git", [
          "clone",
          "-q",
          "--bare",
          dir,
          join(bin, "remote"),
        ]);
      }
      writeFileSync(join(bin, "log"), "");
      writeFileSync(join(bin, "pulls.json"), JSON.stringify(plan.pulls));
      let output = "";
      let code = 0;
      try {
        output = execFileSync(
          "bash",
          [join(ROOT, "scripts/release/publish.sh")],
          {
            cwd: dir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH}`,
              VERSION: plan.version,
              PREVIOUS: plan.previous,
              BASE: plan.base,
              TREE: plan.tree,
              PULLS: join(bin, "pulls.json"),
              IMAGES: "ghcr.io/a/b docker.io/a/b",
              IMAGE_DIR: join(bin, "images"),
              REMOTE: join(bin, "remote"),
              LOG: join(bin, "log"),
              TAGS: join(bin, "tags"),
              FAKE_VERSION: `${plan.version}-${plan.tree.slice(0, 7)}`,
              ...env,
            },
          },
        );
      } catch (error) {
        code = (error as { status: number }).status;
        output = String((error as { stdout: string }).stdout);
      }
      return {
        code,
        output,
        log: readFileSync(join(bin, "log"), "utf8").split("\n").filter(Boolean),
        remoteTags: execFileSync("git", ["tag"], {
          cwd: join(bin, "remote"),
          encoding: "utf8",
        })
          .split("\n")
          .filter(Boolean),
      };
    };
    const tagsIn = (log: string[]) =>
      log.filter((l) => l.startsWith("tag ghcr")).map((l) => l.split(":")[1]);

    it("publishes once, and a second run changes nothing", async () => {
      merge(open(1, { "src/app.ts": "2" }));
      const plan = await decide();
      const first = publish(plan);
      expect(first.output).toContain("- Title 1 (#1), by ann");
      expect(first.code).toBe(0);
      expect(first.remoteTags).toEqual(["v0.49.0", "v0.49.1"]);
      expect(tagsIn(first.log)).toEqual([
        "0.49.1",
        "v0.49.1",
        "0.49",
        "latest",
      ]);
      expect(first.log.at(-1)).toBe("release v0.49.1 --latest=true");
      // Main did not move, and the tag is exactly the planned files.
      expect(git("rev-parse", "main")).toBe(plan.base);
      expect(git("rev-parse", "v0.49.1^{tree}")).toBe(plan.tree);
      expect(git("rev-parse", "v0.49.1^1")).toBe(plan.base);

      const second = publish(plan);
      expect(second.code).toBe(0);
      expect(tagsIn(second.log)).toEqual(["0.49", "latest"]);
    });

    it("continues after a failure halfway", async () => {
      merge(open(1, { "src/app.ts": "2" }));
      const plan = await decide();
      const failed = publish(plan, { FAIL_AT: "image-tags" });
      expect(failed.code).not.toBe(0);
      expect(failed.remoteTags).toContain("v0.49.1");
      expect(failed.log.join()).not.toContain("release");
      const again = await decide();
      expect(again.action).toBe("finish");
      const done = publish(again);
      expect(done.code).toBe(0);
      expect(done.remoteTags).toEqual(["v0.49.0", "v0.49.1"]);
      expect(tagsIn(done.log)).toEqual(["0.49.1", "v0.49.1", "0.49", "latest"]);
    });

    it("refuses an image of something else", async () => {
      merge(open(1, { "src/app.ts": "2" }));
      const plan = await decide();
      const result = publish(plan, { FAKE_VERSION: "0.49.1-fffffff" });
      expect(result.code).not.toBe(0);
      expect(result.remoteTags).toEqual(["v0.49.0"]);
      expect(result.log).toEqual([]);
    });

    it("refuses a number that was taken in the meantime", async () => {
      merge(open(1, { "src/app.ts": "2" }));
      const plan = await decide();
      git("tag", "-a", "v0.50.0", "-m", "x");
      const overtaken = publish(plan);
      expect(overtaken.code).not.toBe(0);
      expect(overtaken.log).toEqual([]);
      git("tag", "-d", "v0.50.0");
      git("tag", "-a", "v0.49.1", "-m", "by hand");
      expect(publish(plan).code).not.toBe(0);
    });
  });
});

describe("workflows", () => {
  const read = (name: string) => {
    for (const base of [
      "scripts/oss/overlay/.github/workflows",
      ".github/workflows",
    ]) {
      try {
        return readFileSync(resolve(ROOT, base, name), "utf8");
      } catch {}
    }
    throw new Error(name);
  };

  it("keeps secrets and write access away from code that is not merged", () => {
    for (const name of ["build-release.yml", "prepare-release.yml"]) {
      const text = read(name);
      expect(text).not.toMatch(/secrets\./);
      expect(text).not.toMatch(/: write$/m);
      expect(text).not.toMatch(/cache-to|secrets: inherit/);
    }
    expect(read("prepare-release.yml")).not.toMatch(/^ {2}pull_request/m);
  });

  it("gives write access only to the jobs that publish and restart", () => {
    const jobs = read("release.yml").split(/^ {2}(?=[\w-]+:$)/m);
    const writers = jobs
      .filter((job) => /: write$/m.test(job))
      .map((job) => job.slice(0, job.indexOf(":")));
    expect(writers).toEqual(["publish", "continue"]);
  });
});
