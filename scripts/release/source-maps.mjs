#!/usr/bin/env node
// Release gate for source maps, run by .github/workflows/docker-build.yml on
// tag builds. Without maps in the error tracker, a production error cannot be
// traced to a line of code.
//
//   node scripts/release/source-maps.mjs require-token   before the build
//   node scripts/release/source-maps.mjs verify          after the upload
//
// Environment: FEJLSPOR_AUTH_TOKEN (upload), FEJLSPOR_READ_TOKEN (optional,
// for verify), NEXT_PUBLIC_SENTRY_RELEASE, FEJLSPOR_URL, FEJLSPOR_PROJECT.
// Tokens are never printed.
import { fileURLToPath } from "node:url";

const SKIP_HINT =
  "For an urgent release, set the repository variable SKIP_SOURCE_MAP_CHECK=true (docs/RELEASING.md).";

export function requireToken(env) {
  if (env.FEJLSPOR_AUTH_TOKEN) return { ok: true, message: "upload token set" };
  return {
    ok: false,
    message: `FEJLSPOR_AUTH_TOKEN is empty, so the release would have no source maps. ${SKIP_HINT}`,
  };
}

export async function verifyRelease(env, fetchImpl = fetch) {
  const release = env.NEXT_PUBLIC_SENTRY_RELEASE;
  const token = env.FEJLSPOR_READ_TOKEN || env.FEJLSPOR_AUTH_TOKEN;
  if (!release || !token) {
    return {
      ok: false,
      message: `Cannot verify: release name or token is missing. ${SKIP_HINT}`,
    };
  }
  const base = (env.FEJLSPOR_URL || "https://fejlspor.mahoje.dk").replace(
    /\/$/,
    "",
  );
  const project = env.FEJLSPOR_PROJECT || "timetrack";
  const url = `${base}/api/v1/projects/${encodeURIComponent(project)}/releases/verify?release=${encodeURIComponent(release)}`;
  let report;
  try {
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      return {
        ok: false,
        message: `The error tracker answered HTTP ${response.status}; the release was not verified. ${SKIP_HINT}`,
      };
    }
    report = await response.json();
  } catch {
    return {
      ok: false,
      message: `The error tracker could not be reached; the release was not verified. ${SKIP_HINT}`,
    };
  }
  if (report?.ok === true) {
    return { ok: true, message: `source maps verified for ${release}` };
  }
  // Reason codes only; the full report is available from the same URL.
  const codes = [
    ...new Set(JSON.stringify(report).match(/(?<="code":")[a-z_]+/g) ?? []),
  ];
  return {
    ok: false,
    message: `Errors from ${release} cannot be read: ${codes.join(", ") || "unknown reason"}. ${SKIP_HINT}`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  const result =
    command === "require-token"
      ? requireToken(process.env)
      : command === "verify"
        ? await verifyRelease(process.env)
        : { ok: false, message: "usage: source-maps.mjs require-token|verify" };
  if (result.ok) console.log(result.message);
  else console.error(`::error title=Source maps::${result.message}`);
  process.exit(result.ok ? 0 : 1);
}
