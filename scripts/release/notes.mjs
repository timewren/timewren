#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Prints the GitHub release notes for a version from CHANGELOG.md. Changes nothing.
//
//   node scripts/release/notes.mjs --version 0.39.0 --published v0.37.5,v0.34.0
//
// --published lists the releases that already exist. The notes cover every
// section since the newest of them, also versions that were never published.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { previousRelease, releaseNotes } from "./lib.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const version = arg("version");
if (!version) {
  console.error("--version is required, e.g. --version 0.39.0");
  process.exit(2);
}
const published = (arg("published") ?? "").split(",").filter(Boolean);
process.stdout.write(
  releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), {
    version,
    since: previousRelease(published, version),
  }),
);
