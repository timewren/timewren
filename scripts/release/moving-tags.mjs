#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Prints the moving image tags that VERSION may take, one per line: X.Y when it
// is the highest of that minor, `latest` when it is the highest of all. A
// prerelease gets none. Reads the existing version tags from standard input.
//
//   git tag --list 'v*' | VERSION=1.2.3 node scripts/release/moving-tags.mjs
import { readFileSync } from "node:fs";
import { movingTags } from "./auto-lib.mjs";

const names = readFileSync(0, "utf8").split("\n").filter(Boolean);
console.log(movingTags(process.env.VERSION ?? "", names).join("\n"));
