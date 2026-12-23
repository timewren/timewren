import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Binds the release gates together: a job that is removed from a `needs` list
// would otherwise disappear without anything turning red. The workflows are
// not part of the public repository, so the test is skipped there. The public
// repository has a ci.yml of its own, so checks.yml tells the two apart.
const file = ".github/workflows/ci.yml";
const isReleaseRepo = existsSync(".github/workflows/checks.yml");

/** Text of each job in the workflow, by job id. */
function readJobs() {
  const [, body] = readFileSync(file, "utf8").split(/^jobs:$/m);
  const parts = body.split(/^ {2}([\w-]+):$/m).slice(1);
  const jobs: Record<string, string> = {};
  for (let i = 0; i < parts.length; i += 2) jobs[parts[i]] = parts[i + 1];
  return jobs;
}

describe.skipIf(!isReleaseRepo)("release pipeline (ci.yml)", () => {
  const jobs = isReleaseRepo ? readJobs() : {};
  const needs = (job: string) =>
    (/^ {4}needs: \[?([^\]\n]*)\]?$/m.exec(jobs[job] ?? "")?.[1] ?? "")
      .split(",")
      .map((name) => name.trim());

  it("deploys only release tags", () => {
    expect(jobs.deploy).toMatch(
      /^ {4}if: .*&& startsWith\(github\.ref, 'refs\/tags\/v'\) &&/m,
    );
  });

  it("checks migrations before a merge and before a deploy", () => {
    const step = /^ {6}- run: node scripts\/check-migration-safety\.mjs$/m;
    expect(readFileSync(".github/workflows/checks.yml", "utf8")).toMatch(step);
    expect(jobs.checks).toContain("uses: ./.github/workflows/checks.yml");
    expect(needs("deploy")).toContain("checks");
  });

  it("deploys only after the smoke test of the built image", () => {
    expect(needs("smoke")).toContain("build");
    expect(jobs.smoke).toContain("scripts/e2e/release-smoke.sh");
    expect(jobs.smoke).not.toContain("continue-on-error");
    expect(needs("deploy")).toEqual(
      expect.arrayContaining(["checks", "model-test", "build", "smoke"]),
    );
    expect(needs("notify")).toContain("smoke");
  });

  it("moves the release tags only after the smoke test", () => {
    expect(needs("publish-tags")).toEqual(
      expect.arrayContaining(["checks", "model-test", "build", "smoke"]),
    );
    expect(needs("deploy")).toContain("publish-tags");
    expect(needs("notify")).toContain("publish-tags");

    const build = readFileSync(".github/workflows/docker-build.yml", "utf8");
    const pushed = [...build.matchAll(/^ {10}tags: \$\{\{ (.+) \}\}$/gm)].map(
      ([, value]) => value,
    );
    expect(pushed).toEqual([
      "steps.push-tags.outputs.app",
      "steps.push-tags.outputs.cron",
    ]);
  });

  it("verifies the served version after the deploy", () => {
    expect(needs("verify")).toContain("deploy");
    expect(jobs.verify).toContain("node scripts/release/verify.mjs");
  });

  it.each([
    "https://a.test/api/health",
    "https://a.test/api/health https://b.test/api/health",
    "\n  https://a.test/api/health\nhttps://b.test/api/health\n",
  ])("verifies the first address in UPTIME_HEALTH_URL: %j", (list) => {
    // Runs the step's own script, with `node` and `jq` replaced by stubs.
    const [, block] = jobs.verify.split(/^ {8}run: \|$/m);
    const script = block
      .replace(/^ {10}/gm, "")
      .replace(/^ {2}# ─[\s\S]*/m, "");
    const output = execFileSync(
      "bash",
      [
        "-eo",
        "pipefail",
        "-c",
        `node() { printf '%s\\n' "$@"; }\njq() { echo 1.2.3; }\n${script}`,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, HEALTH_URL: list, GITHUB_SHA: "0123456789" },
      },
    );
    expect(output.trimEnd().split("\n")).toEqual([
      "scripts/release/verify.mjs",
      "--url",
      "https://a.test/api/health",
      "--expect",
      "1.2.3-0123456",
    ]);
  });

  it("raises an alarm when the verification fails", () => {
    expect(needs("notify")).toContain("verify");
  });
});
