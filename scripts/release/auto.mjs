#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Releases merged pull requests (release.yml and prepare-release.yml).
// See docs/oss/versioning.md, "Automatic releases".
//
//   auto.mjs decide --sha <main commit>              what to do for main
//   auto.mjs plan   --sha <main commit> --pr <n> --head <sha>
//                                                    what to prepare before #n is merged
//   auto.mjs tree   --base <sha> [--head <sha>] --version X.Y.Z --previous X.Y.Z
//                   --date YYYY-MM-DD [--expect <tree>] [--out <dir>]
//                                                    makes the release tree, prints its hash
//   auto.mjs notes  --tree <tree> --version X.Y.Z --previous X.Y.Z --pulls <json file>
//
// decide and plan print JSON, and write it as outputs when GITHUB_OUTPUT is set.
// Nothing here publishes: publish.sh does. Needs a full clone with tags, and
// GH_TOKEN with read access.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  decide,
  highest,
  newEntries,
  nextVersion,
  notes,
  releaseChangelog,
  setPackageVersion,
  TRAILER,
} from "./auto-lib.mjs";
import { checkRelease, parseVersion } from "./lib.mjs";

const REPO = process.env.GITHUB_REPOSITORY ?? "timewren/timewren";
const IMAGE = "timewren/timewren";

/** Where Git runs. The tests point it at a repository of their own. */
export const repository = { dir: process.cwd() };

const git = (args, options = {}) =>
  execFileSync("git", args, {
    cwd: repository.dir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  }).trimEnd();
const file = (ref, path) =>
  execFileSync("git", ["show", `${ref}:${path}`], {
    cwd: repository.dir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
const ok = (args) => {
  try {
    git(args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

// --- GitHub and the registry ----------------------------------------------------

async function request(url, headers) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers }).catch((error) => ({
      ok: false,
      status: error.message,
    }));
    if (response.ok) return response;
    if (attempt === 4 || [401, 403, 404, 422].includes(response.status))
      throw new Error(`${url}: ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}
async function pages(url, headers, pick) {
  const items = [];
  let next = url;
  while (next) {
    const response = await request(next, headers);
    items.push(...pick(await response.json()));
    const link = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/);
    next = link && new URL(link[1], next).href;
  }
  return items;
}

/** Everything decide() and plan() read from outside Git. Replaced in the tests. */
export const remote = () => {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${process.env.GH_TOKEN}`,
    "x-github-api-version": "2022-11-28",
  };
  const api = `https://api.github.com/repos/${REPO}`;
  const get = async (path) => (await request(`${api}${path}`, headers)).json();
  return {
    releases: async () =>
      (await pages(`${api}/releases?per_page=100`, headers, (x) => x))
        .filter((r) => !r.draft)
        .map((r) => ({ tag: r.tag_name, prerelease: r.prerelease })),
    imageTags: async () => {
      const { token } = await (
        await request(
          `https://ghcr.io/token?scope=repository:${IMAGE}:pull&service=ghcr.io`,
          {},
        )
      ).json();
      return pages(
        `https://ghcr.io/v2/${IMAGE}/tags/list?n=1000`,
        { authorization: `Bearer ${token}` },
        (x) => x.tags ?? [],
      );
    },
    /** Recently merged pull requests to main, newest first. */
    merged: async () =>
      (
        await get(
          "/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100",
        )
      ).filter((p) => p.merged_at),
    pullOf: async (sha) =>
      (await get(`/commits/${sha}/pulls`)).filter(
        (p) => p.merged_at && p.base.ref === "main",
      ),
    pull: (number) => get(`/pulls/${number}`),
    paths: (number) =>
      pages(`${api}/pulls/${number}/files?per_page=100`, headers, (x) =>
        x.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)),
      ),
    checks: async (sha) => {
      const runs = await pages(
        `${api}/commits/${sha}/check-runs?filter=latest&per_page=100`,
        headers,
        (x) => x.check_runs,
      );
      // A check counts only as green when every run with that name is.
      const result = {};
      for (const run of runs.filter((r) => r.app?.slug === "github-actions")) {
        const conclusion = run.conclusion ?? run.status;
        if (result[run.name] === undefined || conclusion !== "success")
          result[run.name] = conclusion;
      }
      return result;
    },
    /** How the newest finished "Source checks" on main ended. */
    mainChecks: async () => {
      const { workflow_runs } = await get(
        "/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=30",
      );
      // A newer push cancels the run before it, which says nothing about main.
      return workflow_runs.find((r) => r.conclusion !== "cancelled")
        ?.conclusion;
    },
    jobs: async (run) =>
      pages(`${api}/actions/runs/${run}/jobs?per_page=100`, headers, (x) =>
        x.jobs.filter((j) => j.conclusion === "success").map((j) => j.name),
      ),
    /** Runs that stored an artifact with this name. */
    artifactRuns: async (name) => {
      const { artifacts } = await get(
        `/actions/artifacts?name=${encodeURIComponent(name)}&per_page=30`,
      );
      return Promise.all(
        artifacts
          .filter((a) => !a.expired)
          .map((a) => get(`/actions/runs/${a.workflow_run.id}`)),
      );
    },
  };
};

// --- the release tree -----------------------------------------------------------

/** The tree GitHub gets when it merges `head` into `base`. */
const mergedTree = (base, head) =>
  head
    ? git(["merge-tree", "--write-tree", "--no-messages", base, head])
    : git(["rev-parse", `${base}^{tree}`]);

/**
 * The released files: the merge with the version and the changelog filled in.
 * Same input, same hash. That hash is what ties an image built before the merge
 * to the code that was merged.
 */
export function releaseTree({ base, head, version, previous, date }) {
  const source = mergedTree(base, head);
  const changelog = releaseChangelog(
    file(source, "CHANGELOG.md"),
    file(`v${previous}`, "CHANGELOG.md"),
    { version, date },
  );
  const files = {
    "package.json": setPackageVersion(file(source, "package.json"), version, 1),
    "package-lock.json": setPackageVersion(
      file(source, "package-lock.json"),
      version,
      2,
    ),
    "CHANGELOG.md": changelog,
  };
  const problems = checkRelease({
    pkgVersion: version,
    changelog,
    tags: [`v${version}`],
    requireTag: true,
    automatic: true,
  });
  if (problems.length) throw new Error(problems.join("\n"));

  const dir = mkdtempSync(join(tmpdir(), "release-tree-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  try {
    git(["read-tree", source], { env });
    for (const [path, content] of Object.entries(files)) {
      const blob = git(["hash-object", "-w", "--stdin"], { input: content });
      git(["update-index", "--cacheinfo", `100644,${blob},${path}`], { env });
    }
    return git(["write-tree"], { env });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

function checkout(tree, out) {
  const dir = mkdtempSync(join(tmpdir(), "release-tree-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  try {
    git(["read-tree", tree], { env });
    git(["checkout-index", "-a", `--prefix=${out.replace(/\/*$/, "/")}`], {
      env,
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

// --- state ----------------------------------------------------------------------

const versionTags = () => git(["tag", "--list", "v*"]).split("\n");
const isAutomatic = (version) =>
  new RegExp(`^${TRAILER}: [0-9a-f]{40}$`, "m").test(
    git(["log", "-1", "--format=%B", `v${version}^{commit}`]),
  );

/** The files that differ between a release and a tree, except the version itself. */
const changedPaths = (version, tree) =>
  git(["diff", "--no-renames", "--name-only", `v${version}`, tree])
    .split("\n")
    .filter(Boolean);

/**
 * Every version tag is taken, but only some are releases. A maintainer gives up on
 * a version that cannot be finished by making its GitHub release a prerelease;
 * then the one before it is the newest again, and the number stays used.
 */
async function state(api, sha) {
  const [released, images] = await Promise.all([
    api.releases(),
    api.imageTags(),
  ]);
  const tags = versionTags();
  const skipped = released.filter((r) => r.prerelease).map((r) => r.tag);
  const counted = tags.filter((t) => !skipped.includes(t));
  const version = highest(counted);
  if (!version) throw new Error("There is no version tag.");
  return {
    published: [...tags, ...released.map((r) => r.tag), ...images],
    previous: highest(counted.filter((t) => t !== `v${version}`)),
    skipped: skipped.filter((t) => parseVersion(t) && !t.includes("-")),
    // The images of this version are out, also if the rest of it is not.
    imaged: images.includes(version),
    tag: {
      version,
      automatic: isAutomatic(version),
      released: released.some((r) => r.tag === `v${version}` && !r.prerelease),
      containsHead: ok(["merge-base", "--is-ancestor", sha, `v${version}`]),
    },
  };
}

/** Merged pull requests among the first-parent commits after `since`. */
async function mergedPulls(api, since, sha) {
  const commits = git([
    "rev-list",
    "--first-parent",
    "--reverse",
    `${git(["merge-base", since, sha])}..${sha}`,
  ])
    .split("\n")
    .filter(Boolean);
  if (commits.length === 0) return [];
  const recent = new Map(
    (await api.merged()).map((p) => [p.merge_commit_sha, p]),
  );
  const found = new Map();
  for (const commit of commits) {
    // The sync writes this trailer and never merges pull requests.
    const message = git(["log", "-1", "--format=%B", commit]);
    let pull = recent.get(commit);
    if (!pull) pull = (await api.pullOf(commit))[0];
    if (!pull) {
      // Just merged and not listed yet: the message names it. Without this the
      // release would be skipped without a word.
      const number = /^Merge pull request #(\d+) |\(#(\d+)\)$/.exec(
        message.split("\n")[0],
      );
      if (number) {
        const named = await api
          .pull(Number(number[1] ?? number[2]))
          .catch(() => null);
        if (named?.merged_at && named.merge_commit_sha === commit) pull = named;
      }
    }
    if (pull) found.set(pull.number, pull);
  }
  return Promise.all(
    [...found.values()].map(async (pull) => ({
      number: pull.number,
      title: pull.title,
      author: pull.user?.type === "User" ? pull.user.login : null,
      paths: await api.paths(pull.number),
      checks: await api.checks(pull.head.sha),
    })),
  );
}

const hasBreaking = (ref, version) =>
  newEntries(
    file(ref, "CHANGELOG.md"),
    file(`v${version}`, "CHANGELOG.md"),
  ).some(([name]) => name === "Breaking");

export const artifactName = (tree, arch) => `image-${tree}-${arch}`;

/**
 * The run that already built and tested exactly this tree. Anyone can upload an
 * artifact with any name from a pull request, so the name proves nothing: the
 * run must be our own workflow, started from main in this repository.
 */
export async function preparedRun(api, tree) {
  const trusted = (run) =>
    run.path === ".github/workflows/prepare-release.yml" &&
    ["workflow_run", "workflow_dispatch"].includes(run.event) &&
    run.head_branch === "main" &&
    run.head_repository?.full_name === REPO &&
    run.repository?.full_name === REPO &&
    run.status === "completed" &&
    run.conclusion === "success";
  // The job names have the tree hash in them. GitHub sets them before any job
  // starts, so nothing that runs in a job can claim another tree.
  const jobs = [
    `build / build (amd64) ${tree}`,
    `build / build (arm64) ${tree}`,
    `build / upgrade-smoke ${tree}`,
  ];
  const [amd64, arm64] = await Promise.all(
    ["amd64", "arm64"].map(async (arch) =>
      (await api.artifactRuns(artifactName(tree, arch)))
        .filter(trusted)
        .map((run) => run.id),
    ),
  );
  for (const id of amd64.filter((x) => arm64.includes(x))) {
    const done = await api.jobs(id);
    if (jobs.every((name) => done.includes(name))) return id;
  }
  return null;
}

const day = (date) => date.toISOString().slice(0, 10);

/** @returns {Promise<Record<string, unknown>>} */
export async function decideRelease(api, { sha, now = new Date() }) {
  const { tag, published, previous, skipped, imaged } = await state(api, sha);
  const pulls = tag.containsHead
    ? []
    : await mergedPulls(api, `v${tag.version}`, sha);
  const decision = decide({
    tag,
    published,
    pulls,
    pkgVersion: JSON.parse(file(sha, "package.json")).version,
    breaking: !tag.containsHead && hasBreaking(sha, tag.version),
    changed: tag.containsHead ? [] : changedPaths(tag.version, sha),
    main: await api.mainChecks(),
  });

  if (decision.action === "finish") {
    // Everything is in the tag, so the same tree comes out again.
    const { version } = decision;
    const base = git(["rev-parse", `v${version}^1`]);
    const date = new RegExp(
      `^## \\[${version.replaceAll(".", "\\.")}\\] - (\\S+)`,
      "m",
    ).exec(file(`v${version}`, "CHANGELOG.md"))[1];
    const tree = git(["rev-parse", `v${version}^{tree}`]);
    const missing = await mergedPulls(api, `v${previous}`, base);
    return {
      ...decision,
      ...{ base, previous, date, tree, skipped, pulls: missing.map(brief) },
      // Images that are out are used again: a new build would have other digests.
      imaged,
      prepared: imaged ? null : await preparedRun(api, tree),
    };
  }
  if (decision.action !== "release") return decision;

  const plan = {
    base: sha,
    previous: tag.version,
    version: decision.version,
    skipped,
  };
  // The date is part of the tree, and a pull request may be prepared before midnight.
  for (const date of [day(now), day(new Date(now.getTime() - 86_400_000))]) {
    const tree = releaseTree({ ...plan, date });
    const prepared = await preparedRun(api, tree);
    if (prepared)
      return {
        ...decision,
        ...plan,
        date,
        tree,
        prepared,
        pulls: pulls.map(brief),
      };
  }
  const date = day(now);
  return {
    ...decision,
    ...plan,
    ...{ date, tree: releaseTree({ ...plan, date }), prepared: null },
    pulls: pulls.map(brief),
  };
}
const brief = ({ number, title, author }) => ({ number, title, author });

/** The release #pr would make if it were merged into `sha` now. */
export async function planPull(api, { sha, pr, head, now = new Date() }) {
  const pull = await api.pull(pr);
  if (pull.head.sha !== head)
    throw new Error(`#${pr} is at ${pull.head.sha} now, not ${head}.`);
  if (pull.state !== "open" || pull.base.ref !== "main")
    return { action: "none", reason: `#${pr} is not open against main.` };
  const { tag, published } = await state(api, sha);
  let source;
  try {
    source = mergedTree(sha, head);
  } catch {
    return { action: "none", reason: `#${pr} has conflicts with main.` };
  }
  const green = { "Source checks": "success", DCO: "success" };
  const decision = decide({
    tag: { ...tag, containsHead: false },
    published,
    // The checks may still be running: decide() looks at them after the merge.
    pulls: [{ number: pr, paths: await api.paths(pr), checks: green }],
    pkgVersion: JSON.parse(file(source, "package.json")).version,
    breaking: hasBreaking(source, tag.version),
    changed: changedPaths(tag.version, source),
    main: "success",
  });
  if (decision.action !== "release") return { ...decision, action: "none" };
  const plan = {
    base: sha,
    head,
    previous: tag.version,
    version: nextVersion(published),
    date: day(now),
  };
  const tree = releaseTree(plan);
  return {
    ...decision,
    ...plan,
    tree,
    prepared: await preparedRun(api, tree),
  };
}

// --- command line ---------------------------------------------------------------

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const arg = (name, required = true) => {
    const i = rest.indexOf(`--${name}`);
    const value = i >= 0 ? rest[i + 1] : undefined;
    if (required && !value) throw new Error(`--${name} is required`);
    return value;
  };
  const sha = (name, required) => {
    const value = arg(name, required);
    if (value && !/^[0-9a-f]{40}$/.test(value))
      throw new Error(`--${name} must be a full commit SHA`);
    return value;
  };
  const version = (name) => {
    const value = arg(name);
    if (!parseVersion(value)) throw new Error(`--${name} must be a version`);
    return value;
  };
  const report = (result) => {
    console.log(JSON.stringify(result, null, 2));
    if (!process.env.GITHUB_OUTPUT) return;
    const lines = Object.entries({
      ...{ head: "", prepared: "", imaged: false },
      ...result,
    }).map(
      ([key, value]) =>
        `${key}=${typeof value === "string" ? value : JSON.stringify(value ?? "")}`,
    );
    // JSON and single-line reasons only, so no value can add an output of its own.
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${lines.map((l) => l.replace(/[\r\n]+/g, " ").replace(/=""$/, "=")).join("\n")}\n`,
    );
  };

  if (command === "decide") {
    report(await decideRelease(remote(), { sha: sha("sha") }));
  } else if (command === "plan") {
    const pr = Number(arg("pr"));
    if (!Number.isInteger(pr) || pr < 1) throw new Error("--pr is a number");
    report(
      await planPull(remote(), { sha: sha("sha"), pr, head: sha("head") }),
    );
  } else if (command === "tree") {
    const v = version("version");
    // A tag of ours that has to be finished is the tree, also if this script has
    // changed since it was made.
    const tagged =
      ok(["rev-parse", "-q", "--verify", `refs/tags/v${v}`]) && isAutomatic(v);
    const tree = tagged
      ? git(["rev-parse", `v${v}^{tree}`])
      : releaseTree({
          base: sha("base"),
          head: sha("head", false),
          version: v,
          previous: version("previous"),
          date: arg("date"),
        });
    const expected = arg("expect", false);
    if (expected && expected !== tree)
      throw new Error(`The release tree is ${tree}, expected ${expected}.`);
    const out = arg("out", false);
    if (out) checkout(tree, out);
    console.log(tree);
  } else if (command === "notes") {
    const previous = version("previous");
    process.stdout.write(
      notes({
        changelog: unreleasedAgain(file(arg("tree"), "CHANGELOG.md"), arg),
        previousChangelog: file(`v${previous}`, "CHANGELOG.md"),
        version: version("version"),
        previous,
        pulls: JSON.parse(readFileSync(arg("pulls"), "utf8")),
      }),
    );
  } else {
    throw new Error("decide, plan, tree or notes");
  }
}

/** In a release tree the new entries are under the version, not [Unreleased]. */
const unreleasedAgain = (changelog, arg) =>
  changelog
    .replace(/^## \[Unreleased\]\n+/m, "")
    .replace(`## [${arg("version")}] - `, "## [Unreleased] - ");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::${error.message.replace(/\n/g, " ")}`);
    process.exit(1);
  });
}
