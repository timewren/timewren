import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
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
const GIT_PATH = execFileSync("bash", ["-c", "command -v git"], {
  encoding: "utf8",
}).trim();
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
    ["scripts/lib/backup-common.sh", true],
    ["next.config.ts", true],
    ["src/lib/db/schema.ts", true],
    ["a-new-file.sh", true],
    ["scripts/a-new-script.ts", true],
    ["a-new-folder/x.ts", true],
    ["src/lib/invoices/totals.ts", false],
    ["package.json", false],
    ["docs/a.md", false],
  ])("%s needs a maintainer: %s", (path, expected) => {
    expect(needsMaintainer(path)).toBe(expected);
  });

  it("knows every file that runs on an installation's data at start, backup and restore", () => {
    const isFile = (path: string) =>
      existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isFile();
    const text = (path: string) => readFileSync(join(ROOT, path), "utf8");
    const bundled = [
      ...text("scripts/build-runtime-scripts.mjs")
        .split("export const entries = {")[1]
        .split("};")[0]
        .matchAll(/"(scripts\/[^"]+)"/g),
    ].map((m) => m[1]);
    expect(bundled).toContain("scripts/migrate-safe.ts");
    // What the image gets from scripts/, and what an operator runs.
    const copied = [
      ...text("Dockerfile").matchAll(/\/app\/((?:scripts|cron)\/[\w./-]+)/g),
    ].map((m) => m[1]);
    const shell = ["install", "upgrade", "backup", "restore", "startup"].map(
      (name) => `scripts/${name}.sh`,
    );
    const todo = [...bundled, ...copied, ...shell, "src/instrumentation.ts"];
    const seen = new Set<string>();
    while (todo.length > 0) {
      const path = todo.pop() as string;
      if (seen.has(path)) continue;
      seen.add(path);
      const found = path.endsWith(".sh")
        ? [...text(path).matchAll(/\/(lib\/[\w-]+\.sh)/g)].map(
            (m) => `./${m[1]}`,
          )
        : [
            ...text(path).matchAll(
              /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s*["']([^"']+)["']/g,
            ),
          ].map((m) => m[1] ?? m[2] ?? m[3]);
      for (const spec of found) {
        const base = spec.startsWith("@/")
          ? join("src", spec.slice(2))
          : spec.startsWith(".")
            ? normalize(join(dirname(path), spec))
            : null;
        if (!base) continue; // a package: package-lock.json
        const file = ["", ".ts", ".tsx", ".mjs", ".js", ".json", "/index.ts"]
          .map((end) => base + end)
          .find(isFile);
        if (!file) throw new Error(`${path} imports ${spec}: not found`);
        todo.push(file);
      }
    }
    expect(seen.size).toBeGreaterThan(25);
    expect([...seen].filter((path) => !needsMaintainer(path))).toEqual([]);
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
  let releases: { tag: string; prerelease: boolean }[] = [];
  let mainChecks: string | undefined = "success";
  let jobs: string[] | null = null;
  const release = (tag: string, prerelease = false) =>
    releases.push({ tag, prerelease });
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
    mainChecks: async () => mainChecks,
    // The jobs of a run that built exactly the trees it has images of.
    jobs: async (id: number) =>
      jobs ??
      Object.entries(runs)
        .filter(([, list]) => list.some((x) => (x as { id: number }).id === id))
        .map(([name]) => name.split("-")[1])
        .flatMap((tree) => [
          `build / build (amd64) ${tree}`,
          `build / build (arm64) ${tree}`,
          `build / upgrade-smoke ${tree}`,
        ]),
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
    releases = [{ tag: "v0.49.0", prerelease: false }];
    mainChecks = "success";
    jobs = null;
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
    release("v0.49.1");
    expect((await decide()).action).toBe("none");
  });

  it("gives a merge during a release its own version", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    const first = await decide();
    merge(open(2, { "src/b.ts": "2" }));
    tagRelease(first);
    release("v0.49.1");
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
    release("v0.50.0");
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
    release("v0.51.0");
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
    release("v0.50.0");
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

  it("waits for a green main, and continues when it is", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    for (const red of ["failure", "timed_out", undefined]) {
      mainChecks = red;
      expect((await decide()).action).toBe("stop");
    }
    mainChecks = "success";
    expect((await decide()).action).toBe("release");
  });

  it("goes on after a version that a maintainer gave up on", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    tagRelease(await decide());
    expect((await decide()).action).toBe("finish");
    release("v0.49.1", true);
    expect(await decide()).toMatchObject({
      action: "release",
      version: "0.49.2",
      previous: "0.49.0",
      skipped: ["v0.49.1"],
      pulls: [{ number: 1 }],
    });
  });

  it("trusts only a run whose own jobs built this tree", async () => {
    merge(open(1, { "src/app.ts": "2" }));
    const { tree } = await decide();
    store(tree, trustedRun(14));
    expect((await decide()).prepared).toBe(14);
    const other = "c".repeat(40);
    jobs = [
      `build / build (amd64) ${other}`,
      `build / build (arm64) ${other}`,
      `build / upgrade-smoke ${other}`,
    ];
    expect((await decide()).prepared).toBe(null);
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

  // --- publish.sh with stand-ins for the registries and GitHub --------------------

  describe("publish.sh", () => {
    const [GHCR, HUB] = ["ghcr.io/a/b", "docker.io/a/b"];
    let bin = "";
    let build = 0;

    /** Empty registries and a remote without the new tag. */
    const fresh = () => {
      bin = mkdtempSync(join(tmpdir(), "auto-release-bin-"));
      dirs.push(bin);
      for (const d of ["reg", "images"]) mkdirSync(join(bin, d));
      const script = (name: string, body: string) => {
        writeFileSync(
          join(bin, name),
          `#!/usr/bin/env bash
set -euo pipefail
# Fails right after call number FAIL_AT has done its work.
step() { n=$(($(cat "$BIN/count" 2>/dev/null || echo 0) + 1)); echo $n > "$BIN/count"; }
late() { [ "$n" != "\${FAIL_AT:-}" ] || exit 1; }
f() { printf '%s' "$BIN/reg/$(tr '/:' '__' <<< "$1")"; }
put() { cp "$1" "$(f "$2@sha256:$(sha256sum "$1" | cut -d' ' -f1)")"; }
${body}`,
        );
        chmodSync(join(bin, name), 0o755);
      };
      // A registry is a folder with one file for each tag and digest.
      script(
        "skopeo",
        `step
ref=\${!#}
if [ "$1 $2" = "inspect --raw" ]; then
  cat "$(f "\${ref#docker://}")" 2>/dev/null || { echo "manifest unknown" >&2; exit 1; }
elif [ "$1" = inspect ]; then
  for a in "$@"; do case $a in amd64 | arm64) arch=$a ;; esac; done
  echo "{\\"architecture\\":\\"$arch\\",\\"config\\":{\\"Env\\":[\\"APP_VERSION=$FAKE_VERSION\\"]}}"
else
  from=\${*: -2:1}; to=\${ref#docker://}
  case $from in
    oci:*) echo "\${to#*@}" > "$(f "$to")" ;;
    *) cp "$(f "\${from#docker://}")" "$(f "$to")"; put "$(f "$to")" "\${to%:*}" ;;
  esac
  echo "copy $to" >> "$BIN/log"
fi
late`,
      );
      script(
        "docker",
        `step
[ "$3 $4" = "create -t" ]
to=$5; shift 5
# One source is copied as it is; two become a new index.
if [ $# = 1 ]; then cat "$(f "$1")" > "$BIN/new"; else printf '%s\n' "\${@#*@}" > "$BIN/new"; fi
cp "$BIN/new" "$(f "$to")"; put "$BIN/new" "\${to%:*}"
echo "tag $to" >> "$BIN/log"
late`,
      );
      script(
        "gh",
        `step
if [ "$2" = view ]; then [ -e "$BIN/release" ] || exit 1; exit 0; fi
echo "$3 \${!#}" >> "$BIN/release"
late`,
      );
      script(
        "git",
        `[ "$1" != push ] || step
# origin has GitHub's address, but nothing leaves this folder.
args=()
for a in "$@"; do [ "$a" = origin ] && [ "$1" != remote ] && a=$BIN/remote; args+=("$a"); done
"$GIT" "\${args[@]}"
[ "$1" != push ] || late`,
      );
      git("clone", "-q", "--bare", dir, join(bin, "remote"));
      for (const tag of git("tag", "-l", "v0.49.1").split("\n").filter(Boolean))
        git("-C", join(bin, "remote"), "tag", "-d", tag);
    };

    /** New archives: the same files built again have other digests. */
    const archives = () => {
      build++;
      for (const arch of ["amd64", "arm64"]) {
        const digest = `sha256:${`${build}${arch}`
          .replace(/[^0-9a-f]/g, "e")
          .padEnd(64, arch === "amd64" ? "1" : "2")}`;
        writeFileSync(
          join(bin, "index.json"),
          JSON.stringify({ manifests: [{ digest }] }),
        );
        execFileSync("tar", [
          ...["-cf", join(bin, "images", `${arch}.tar`)],
          ...["-C", bin, "index.json"],
        ]);
      }
    };

    // biome-ignore lint/suspicious/noExplicitAny: as above
    const publish = (plan: any, env: Record<string, string> = {}) => {
      writeFileSync(join(bin, "log"), "");
      rmSync(join(bin, "count"), { force: true });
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
              GIT: GIT_PATH,
              BIN: bin,
              PATH: `${bin}:${process.env.PATH}`,
              VERSION: plan.version,
              PREVIOUS: plan.previous,
              BASE: plan.base,
              TREE: plan.tree,
              SKIPPED: JSON.stringify(plan.skipped ?? []),
              PULLS: join(bin, "pulls.json"),
              IMAGES: `${GHCR} ${HUB}`,
              IMAGE_DIR: plan.imaged ? "/nowhere" : join(bin, "images"),
              FAKE_VERSION: `${plan.version}-${plan.tree.slice(0, 7)}`,
              ...env,
            },
          },
        );
      } catch (error) {
        const failed = error as { status: number; stdout: string };
        code = failed.status;
        output = String(failed.stdout);
      }
      return {
        code,
        output,
        calls: existsSync(join(bin, "count"))
          ? Number(readFileSync(join(bin, "count"), "utf8"))
          : 0,
        log: readFileSync(join(bin, "log"), "utf8").split("\n").filter(Boolean),
      };
    };
    const content = (ref: string) => {
      const path = join(bin, "reg", ref.replace(/[/:]/g, "_"));
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    };
    const remoteTags = () =>
      git("-C", join(bin, "remote"), "tag").split("\n").filter(Boolean);
    const githubReleases = () =>
      existsSync(join(bin, "release"))
        ? readFileSync(join(bin, "release"), "utf8").trim().split("\n")
        : [];
    /** Everything is out, once, and every tag is the same image. */
    // biome-ignore lint/suspicious/noExplicitAny: as above
    const expectComplete = (plan: any) => {
      const image = content(`${GHCR}:0.49.1`);
      expect(image).not.toBe(null);
      for (const name of ["0.49.1", "v0.49.1", "0.49", "latest"])
        for (const registry of [GHCR, HUB])
          expect(content(`${registry}:${name}`)).toBe(image);
      expect(remoteTags()).toEqual(["v0.49.0", "v0.49.1"]);
      const inRemote = (ref: string) =>
        git("-C", join(bin, "remote"), "rev-parse", ref);
      expect(inRemote("v0.49.1^{tree}")).toBe(plan.tree);
      expect(inRemote("v0.49.1^1")).toBe(plan.base);
      expect(githubReleases()).toEqual(["v0.49.1 --latest=true"]);
    };
    const start = async () => {
      merge(open(1, { "src/app.ts": "2" }));
      git("remote", "add", "origin", "https://github.com/timewren/timewren");
      const plan = await decide();
      fresh();
      archives();
      return plan;
    };

    it("publishes once, and a second run changes nothing", async () => {
      const plan = await start();
      const first = publish(plan);
      expect(first.output).toContain("- Title 1 (#1), by ann");
      expect(first.code).toBe(0);
      expectComplete(plan);
      expect(git("rev-parse", "main")).toBe(plan.base); // main did not move
      const second = publish({ ...plan, imaged: true });
      expect(second.code).toBe(0);
      expectComplete(plan);
      expect(second.log.filter((l) => /:v?0\.49\.1$/.test(l))).toEqual([]);
    });

    it("is finished under the same number after a failure in any step, also with a new build", async () => {
      const plan = await start();
      const { calls } = publish(plan);
      expect(calls).toBeGreaterThan(15);
      const actions = new Set<string>();
      for (let n = 1; n <= calls; n++) {
        git("tag", "-d", "v0.49.1");
        images = ["0.49.0"];
        fresh();
        archives();
        publish(plan, { FAIL_AT: String(n) });
        // The next run starts from a new clone and a new build.
        if (!remoteTags().includes("v0.49.1")) {
          if (git("tag", "-l", "v0.49.1")) git("tag", "-d", "v0.49.1");
        } else if (!git("tag", "-l", "v0.49.1"))
          git("fetch", "-q", join(bin, "remote"), "--tags");
        if (content(`${GHCR}:0.49.1`)) images.push("0.49.1");
        const done = githubReleases().length > 0;
        const again = done ? { ...plan, imaged: true } : await decide();
        actions.add(`${again.action} ${Boolean(again.imaged)}`);
        expect(again).toMatchObject({
          version: "0.49.1",
          tree: plan.tree,
          base: plan.base,
        });
        archives();
        const last = publish(again);
        if (last.code !== 0) throw new Error(`step ${n}: ${last.output}`);
        expectComplete(plan);
      }
      // Before the tag, after the tag, after the images, and after everything.
      expect([...actions].sort()).toEqual([
        "finish false",
        "finish true",
        "release false",
        "release true",
      ]);
    }, 300_000);

    it("refuses an image of something else", async () => {
      const plan = await start();
      const result = publish(plan, { FAKE_VERSION: "0.49.1-fffffff" });
      expect(result.code).not.toBe(0);
      expect(remoteTags()).toEqual(["v0.49.0"]);
      expect(result.log).toEqual([]);
    });

    it("refuses a number that was taken in the meantime", async () => {
      const plan = await start();
      git("tag", "-a", "v0.50.0", "-m", "x");
      const overtaken = publish(plan);
      expect(overtaken.code).not.toBe(0);
      expect(overtaken.log).toEqual([]);
      git("tag", "-d", "v0.50.0");
      git("tag", "-a", "v0.49.1", "-m", "by hand");
      expect(publish(plan).code).not.toBe(0);
    });

    it("publishes from the public repository only", async () => {
      const plan = await start();
      git("remote", "add", "private", "git@github.com:someone/else.git");
      expect(publish(plan, { REMOTE: "private" }).output).toContain(
        "timewren/timewren only",
      );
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
    // Before the merge, the pull request's scripts must not run on the runner.
    expect(read("build-release.yml")).toContain(
      '[ -n "$HEAD" ] || cd "$RUNNER_TEMP/source"',
    );
  });

  it("gives write access only to the jobs that publish and restart", () => {
    const jobs = read("release.yml").split(/^ {2}(?=[\w-]+:$)/m);
    const writers = jobs
      .filter((job) => /: write$/m.test(job))
      .map((job) => job.slice(0, job.indexOf(":")));
    expect(writers).toEqual(["publish", "continue"]);
  });
});
