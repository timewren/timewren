// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// The versions in the public repository, read with git and without a login.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRAILER } from "./auto-lib.mjs";

const PUBLIC_REPOSITORY = "https://github.com/timewren/timewren.git";

const git = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });

/**
 * @param {string} version the version to look at closer
 * @param {string} [url]
 * @returns {{ versions: string[], automatic: boolean }}
 */
export function publicVersions(version, url = PUBLIC_REPOSITORY) {
  // An empty repository: the caller's Git settings and refs stay out of it.
  const dir = mkdtempSync(join(tmpdir(), "public-versions-"));
  try {
    git(["init", "-q"], dir);
    const versions = git(["ls-remote", "--refs", "--tags", url, "v*"], dir)
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("refs/tags/")[1]);
    if (!versions.includes(`v${version}`))
      return { versions, automatic: false };
    git(
      [
        ...["fetch", "-q", "--no-tags", "--depth=1", "--filter=blob:none"],
        ...[url, `refs/tags/v${version}`],
      ],
      dir,
    );
    const message = git(["log", "-1", "--format=%B", "FETCH_HEAD"], dir);
    return { versions, automatic: message.includes(`\n${TRAILER}: `) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
