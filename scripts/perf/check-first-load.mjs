#!/usr/bin/env node
// First-load JS budget for the marketing front pages (#1293).
//
//   npm run build
//   node scripts/perf/check-first-load.mjs [.next]
//
// Reads the prerendered HTML of each page in .next/server/app, takes every
// <script src> under /_next/static, and sums the files in .next/static, raw
// and gzipped (zlib default level, close to what a CDN sends). Fails when a
// page goes over its gzip budget or when a single chunk does. Before #1293 the
// front page loaded 542 KB gzip, 268 KB of it one chunk with every language's
// app texts.
//
// BUILD_PROFILE=selfhost has no marketing pages: the script says so and exits 0.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const KB = 1024;

/**
 * Production before #1293 (full build, measured 23/11-2026): timetrack.dk/
 * 17 scripts, 543 KB gzip; timewren.com/ and /en 14 scripts, 513 KB. The
 * catalog chunk was 268 KB gzip, of which about 74 KB was code once the string
 * literals are removed, so the full build is expected at 275-350 KB
 * (TimeTrack) and 245-320 KB (TimeWren) after the fix. The budgets sit above
 * that range and well below "before minus nothing", so the gate neither fails
 * on chunk packing nor lets the catalog chunk back. The CI build runs with
 * SENTRY_DISABLED=1 and so lands below production.
 */
export const BEFORE_GZIP = { timetrack: 543 * KB, timewren: 513 * KB };
export const CATALOG_CHUNK_GZIP = 268 * KB;

export const BUDGETS = [
  { page: "timetrack /", html: "index.html", totalGzip: 420 * KB },
  {
    page: "timetrack /lp/klippekort",
    html: "lp/klippekort.html",
    totalGzip: 420 * KB,
  },
  {
    page: "timewren /en",
    html: "timewren-site/en.html",
    totalGzip: 390 * KB,
  },
];

/**
 * No single chunk on these pages may be larger than this (gzip). In
 * production the largest chunk apart from the catalog one is 65 KB.
 */
export const MAX_CHUNK_GZIP = 120 * KB;

/**
 * A chunk with this many distinct catalog texts carries a catalog. One or two
 * can be a coincidence (a marketing component with the same sentence); the
 * catalog chunk had hundreds.
 */
export const CATALOG_HIT_LIMIT = 3;

/** Catalogs that must never reach marketing client JS (#1293). */
const MARKER_CATALOGS = ["serverSync", "enterpriseReports"];
const MARKER_LOCALES = ["da", "en"];

function stringValues(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object")
    for (const v of Object.values(node)) stringValues(v, out);
  return out;
}

/**
 * Texts that only exist in the app catalogs: long values from serverSync and
 * enterpriseReports (da and en) that are not also in that locale's `forms`
 * namespace, which the marketing layout sends on purpose. Values with quotes,
 * backslashes or placeholders are left out, because the bundler may escape
 * them differently.
 */
export function catalogMarkers(messagesDir) {
  const markers = new Set();
  for (const locale of MARKER_LOCALES) {
    const formsFile = path.join(messagesDir, locale, "forms.json");
    const forms = existsSync(formsFile)
      ? new Set(stringValues(JSON.parse(readFileSync(formsFile, "utf8"))))
      : new Set();
    for (const ns of MARKER_CATALOGS) {
      const file = path.join(messagesDir, locale, `${ns}.json`);
      for (const v of stringValues(JSON.parse(readFileSync(file, "utf8")))) {
        if (v.length >= 30 && !/["\\{}]/.test(v) && !forms.has(v))
          markers.add(v);
      }
    }
  }
  return [...markers];
}

/** Number of distinct markers in a piece of code. */
export function catalogHits(code, markers) {
  let hits = 0;
  for (const m of markers) if (code.includes(m)) hits++;
  return hits;
}

/** Script paths under /_next/static in an HTML document, in order, deduplicated. */
export function scriptSources(html) {
  const out = [];
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
    const src = m[1].replace(/&amp;/g, "&").split("?")[0];
    if (src.startsWith("/_next/static/") && !out.includes(src)) out.push(src);
  }
  return out;
}

/** Sizes of one page's scripts, read from the build's static directory. */
export function measurePage(html, staticDir, markers = []) {
  const chunks = scriptSources(html).map((src) => {
    const file = path.join(staticDir, src.slice("/_next/static/".length));
    if (!existsSync(file))
      throw new Error(`script ${src} is not in ${staticDir}`);
    const code = readFileSync(file);
    return {
      src,
      raw: code.length,
      gzip: gzipSync(code).length,
      catalogHits: markers.length
        ? catalogHits(code.toString("utf8"), markers)
        : 0,
    };
  });
  return {
    chunks,
    raw: chunks.reduce((s, c) => s + c.raw, 0),
    gzip: chunks.reduce((s, c) => s + c.gzip, 0),
  };
}

/** Budget failures for one measured page, as readable lines. */
export function overBudget(budget, measured, maxChunk = MAX_CHUNK_GZIP) {
  const failures = [];
  if (measured.gzip > budget.totalGzip) {
    failures.push(
      `${budget.page}: ${kb(measured.gzip)} gzip first-load JS, budget ${kb(budget.totalGzip)}`,
    );
  }
  for (const c of measured.chunks) {
    if (c.gzip > maxChunk) {
      failures.push(
        `${budget.page}: ${c.src} is ${kb(c.gzip)} gzip, max ${kb(maxChunk)} per chunk`,
      );
    }
    if (c.catalogHits >= CATALOG_HIT_LIMIT) {
      failures.push(
        `${budget.page}: ${c.src} contains ${c.catalogHits} serverSync/enterpriseReports texts`,
      );
    }
  }
  return failures;
}

const kb = (n) => `${(n / KB).toFixed(1)} KB`;

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const nextDir = path.resolve(process.argv[2] ?? ".next");
  const appDir = path.join(nextDir, "server/app");
  const staticDir = path.join(nextDir, "static");
  if (process.env.BUILD_PROFILE === "selfhost") {
    console.log(
      "check-first-load: selfhost profile has no marketing pages, skipped",
    );
    process.exit(0);
  }
  if (!existsSync(appDir)) {
    console.error(
      `check-first-load: no build in ${nextDir}. Run npm run build first.`,
    );
    process.exit(2);
  }
  const markers = catalogMarkers(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../src/i18n/messages",
    ),
  );
  const failures = [];
  for (const budget of BUDGETS) {
    const file = path.join(appDir, budget.html);
    if (!existsSync(file)) {
      // A page that stops being prerendered must not pass the gate unmeasured.
      failures.push(`${budget.page}: ${budget.html} was not prerendered`);
      continue;
    }
    const measured = measurePage(
      readFileSync(file, "utf8"),
      staticDir,
      markers,
    );
    const biggest = [...measured.chunks].sort((a, b) => b.gzip - a.gzip)[0];
    console.log(
      `${budget.page}: ${measured.chunks.length} scripts, ${kb(measured.raw)} raw, ${kb(measured.gzip)} gzip (budget ${kb(budget.totalGzip)}); largest ${biggest?.src} ${kb(biggest?.gzip ?? 0)} gzip`,
    );
    failures.push(...overBudget(budget, measured));
  }
  if (failures.length) {
    for (const f of failures) console.error(`FAIL ${f}`);
    console.error(
      "\nFirst-load JS over budget. node scripts/perf/client-graph.mjs shows which client import pulls in the app's texts (#1293).",
    );
    process.exit(1);
  }
}
