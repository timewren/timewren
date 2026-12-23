#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only
// Checks that a release is really serving: waits until the health endpoint
// answers 200 with the expected version, then requires every answer to stay
// that way for a while. Read-only, sends nothing but GET requests.
//
//   node scripts/release/verify.mjs --url https://app.example.com/api/health \
//     --expect 0.41.0-abc1234 [--timeout 720] [--stable 180] [--interval 10]
//
// Times are in seconds. The stable window must be longer than the time in
// which the platform can still roll the update back (Swarm: 120 s).
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const REQUEST_TIMEOUT_MS = 10_000;

/** One sample of the health endpoint. Never throws. */
async function sample(url) {
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null);
    const version = typeof body?.version === "string" ? body.version : null;
    return { status: response.status, version };
  } catch (error) {
    return { status: null, version: null, error: error.name ?? "error" };
  }
}

const describe = ({ status, version, error }) =>
  `${status === null ? `no answer (${error})` : `HTTP ${status}`}, version ${version ?? "unknown"}`;

/**
 * @param {{
 *   url: string, expected: string,
 *   timeoutMs: number, stableMs: number, intervalMs: number,
 *   now?: () => number, sleep?: (ms: number) => Promise<unknown>,
 *   log?: (line: string) => void,
 * }} options
 * @returns {Promise<{ ok: boolean, reason: string }>}
 */
export async function verifyRelease({
  url,
  expected,
  timeoutMs,
  stableMs,
  intervalMs,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console.log,
}) {
  const deadline = now() + timeoutMs;
  let goodSince = null;
  let seenGood = false;
  let previous = "";

  for (;;) {
    const result = await sample(url);
    const line = describe(result);
    if (line !== previous) log(line);
    previous = line;

    if (result.status === 200 && result.version === expected) {
      goodSince ??= now();
      seenGood = true;
      if (now() - goodSince >= stableMs)
        return {
          ok: true,
          reason: `${expected} is serving and stayed healthy`,
        };
    } else {
      goodSince = null;
    }

    if (now() + intervalMs > deadline) {
      const rolledBack =
        seenGood && result.version !== null && result.version !== expected;
      return {
        ok: false,
        reason: rolledBack
          ? `${expected} was serving but was rolled back; last answer: ${line}`
          : `${expected} did not stay healthy in time; last answer: ${line}`,
      };
    }
    await sleep(intervalMs);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      expect: { type: "string" },
      timeout: { type: "string", default: "720" },
      stable: { type: "string", default: "180" },
      interval: { type: "string", default: "10" },
    },
  });
  const [timeoutMs, stableMs, intervalMs] = [
    values.timeout,
    values.stable,
    values.interval,
  ].map((seconds) => Number(seconds) * 1000);
  if (
    !values.url ||
    !values.expect ||
    ![timeoutMs, stableMs, intervalMs].every((ms) => ms > 0)
  ) {
    console.error(
      "Usage: verify.mjs --url <health url> --expect <version> [--timeout s] [--stable s] [--interval s]",
    );
    process.exit(2);
  }

  console.log(`Waiting for ${values.expect}`);
  const { ok, reason } = await verifyRelease({
    url: values.url,
    expected: values.expect,
    timeoutMs,
    stableMs,
    intervalMs,
  });
  if (ok) {
    console.log(`release:verify: ok, ${reason}`);
    return;
  }
  console.error(
    process.env.GITHUB_ACTIONS
      ? `::error title=Release not verified::${reason}. See docs/RELEASING.md, "Rollback".`
      : `release:verify: ${reason}. See docs/RELEASING.md, "Rollback".`,
  );
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
