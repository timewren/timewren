#!/usr/bin/env node
// Which source files end up in the browser for a route (#1293).
//
// Walks the static imports from a route's server files (layouts and page) to
// every "use client" boundary and then everything those boundaries import.
// No tree shaking on purpose: Turbopack keeps a module that is imported for
// one constant, together with everything that module imports. That is how
// config.ts -> billing/plan-gate.ts -> i18n/shared-text.ts put every
// language's serverSync and enterpriseReports catalog (813 KB) into the
// marketing front page.
//
// `import type`, `export type` and dynamic `import()` are not followed: they
// are erased, or load in their own chunk on demand.
//
//   node scripts/perf/client-graph.mjs            checks the marketing, app and form routes
//   node scripts/perf/client-graph.mjs --list     also prints the client files
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const src = path.join(root, "src");

/** Routes whose first-load JS must stay free of the app's text catalogs. */
export const MARKETING_ROUTES = {
  "timetrack /": [
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/page.tsx",
  ],
  // Google Ads landing pages and the price pages get the paid traffic.
  "timetrack /lp/[slug]": [
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/lp/[slug]/page.tsx",
  ],
  "timetrack /pricing": [
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/pricing/page.tsx",
  ],
  "timetrack /team-prisberegner": [
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/team-prisberegner/page.tsx",
  ],
  "timewren /[locale]/pricing": [
    "src/app/(timewren)/timewren-site/[locale]/layout.tsx",
    "src/app/(timewren)/timewren-site/[locale]/pricing/page.tsx",
  ],
  "timewren /[locale]": [
    "src/app/(timewren)/timewren-site/[locale]/layout.tsx",
    "src/app/(timewren)/timewren-site/[locale]/page.tsx",
  ],
  // Loaded with every page, whatever the route. instrumentation-client.ts
  // runs in the browser without a "use client" directive.
  "every page": [
    { file: "src/instrumentation-client.ts", client: true },
    "src/app/global-error.tsx",
    "src/app/not-found.tsx",
  ],
};

/**
 * Routes that use the synchronous text helpers in the browser: the signed-in
 * app, the portal and the public pages with a form. They may load the helpers,
 * but not the catalogs: `#i18n/text-catalogs` gives them the page's language.
 */
export const APP_ROUTES = {
  "app /dashboard": [
    "src/app/(app)/dashboard/layout.tsx",
    "src/app/(app)/dashboard/page.tsx",
  ],
  "app /dashboard/enterprise/reports": [
    "src/app/(app)/dashboard/layout.tsx",
    "src/app/(app)/dashboard/enterprise/reports/page.tsx",
  ],
  "app /admin": [
    "src/app/(app)/admin/layout.tsx",
    "src/app/(app)/admin/page.tsx",
  ],
  "app /portal": [
    "src/app/(app)/portal/layout.tsx",
    "src/app/(app)/portal/page.tsx",
  ],
  "timetrack /contact": [
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/contact/page.tsx",
  ],
  "timetrack /minutter-til-timer": [
    "src/app/(marketing)/layout.tsx",
    "src/app/(marketing)/minutter-til-timer/page.tsx",
  ],
};

/**
 * Modules that carry whole catalogs, all languages at once, and the JSON files
 * behind `syncT` and `sharedT`.
 */
export const CATALOG_MODULES = [
  /^src\/i18n\/catalogs\//,
  /^src\/i18n\/messages\/(static|load)\.ts$/,
  /^src\/i18n\/messages\/[^/]+\/(serverSync|enterpriseReports|shared\w+)\.json$/,
  /^src\/i18n\/(server-text|static-catalog|server|text-catalogs\/server)\.ts$/,
];

/**
 * The marketing front pages leave the synchronous helpers out as well: a
 * client component there gets its texts as props from the server
 * (MarketingIntlProvider) instead.
 */
export const FORBIDDEN_IN_CLIENT = [
  ...CATALOG_MODULES,
  /^src\/i18n\/messages\/[^/]+\/[^/]+\.json$/,
  /^src\/i18n\/(sync-text|shared-text)\.ts$/,
];

const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".json"];

function resolveFile(base) {
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
  for (const ext of EXTENSIONS) {
    const index = path.join(base, `index${ext}`);
    if (existsSync(index)) return index;
  }
  return null;
}

const packageImports = JSON.parse(
  readFileSync(path.join(root, "package.json"), "utf8"),
).imports;

/** Resolves an import inside src/, or null for packages. */
export function resolveImport(specifier, fromFile, inClient = false) {
  if (specifier.startsWith("#")) {
    const target = packageImports[specifier];
    if (!target) return null;
    return resolveFile(
      path.join(root, (inClient && target.browser) || target.default),
    );
  }
  if (specifier.startsWith("@/")) {
    return resolveFile(path.join(src, specifier.slice(2)));
  }
  if (specifier.startsWith(".")) {
    return resolveFile(path.resolve(path.dirname(fromFile), specifier));
  }
  return null;
}

const STATIC_IMPORT =
  /(?:^|[\n;])\s*(import|export)\s+(type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g;

/** Static, non-type imports of a source file. */
export function staticImports(code) {
  const out = [];
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
  for (const m of stripped.matchAll(STATIC_IMPORT)) {
    if (m[2]) continue; // import type / export type
    // `import { type A, type B } from` only imports types as well.
    const clause = m[0].match(/\{([^}]*)\}/)?.[1];
    if (
      clause &&
      !/\*|\w+\s*,\s*\{/.test(m[0]) &&
      clause
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .every((s) => s.startsWith("type "))
    ) {
      continue;
    }
    out.push(m[3]);
  }
  return out;
}

export function isClientBoundary(code) {
  return /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/.test(code);
}

/**
 * Every src file that reaches the browser from these entries, with the import
 * chain that brought it in. An entry is a path to a server file, or
 * `{ file, client: true }` for a file that runs in the browser as it is.
 */
/**
 * @param {Array<string | { file: string, client?: boolean }>} entries
 * @param {{ readFile?: (file: string) => string }} [options]
 * @returns {Map<string, string[]>}
 */
export function clientGraph(
  entries,
  { readFile = (f) => readFileSync(f, "utf8") } = {},
) {
  const client = new Map(); // file -> chain
  const seenServer = new Set();
  const queue = entries.map((e) => {
    const file = path.resolve(root, typeof e === "string" ? e : e.file);
    return { file, inClient: typeof e !== "string" && e.client, chain: [file] };
  });
  while (queue.length) {
    const { file, inClient, chain } = queue.shift();
    if (file.endsWith(".json")) {
      if (inClient && !client.has(file)) client.set(file, chain);
      continue;
    }
    const code = readFile(file);
    const nowClient = inClient || isClientBoundary(code);
    if (nowClient) {
      if (client.has(file)) continue;
      client.set(file, chain);
    } else {
      if (seenServer.has(file)) continue;
      seenServer.add(file);
    }
    for (const spec of staticImports(code)) {
      const next = resolveImport(spec, file, nowClient);
      if (next)
        queue.push({
          file: next,
          inClient: nowClient,
          chain: [...chain, next],
        });
    }
  }
  return client;
}

const rel = (f) => path.relative(root, f).split(path.sep).join("/");

/**
 * Forbidden client files per route: [{ route, file, chain }].
 * @param {Record<string, Array<string | { file: string, client?: boolean }>>} [routes]
 * @param {{ readFile?: (file: string) => string, forbidden?: RegExp[] }} [options]
 */
export function findViolations(
  routes = MARKETING_ROUTES,
  { forbidden = FORBIDDEN_IN_CLIENT, ...options } = {},
) {
  const violations = [];
  for (const [route, entries] of Object.entries(routes)) {
    for (const [file, chain] of clientGraph(entries, options)) {
      const r = rel(file);
      if (forbidden.some((re) => re.test(r))) {
        violations.push({ route, file: r, chain: chain.map(rel) });
      }
    }
  }
  return violations;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes("--list")) {
    for (const [route, entries] of Object.entries({
      ...MARKETING_ROUTES,
      ...APP_ROUTES,
    })) {
      const files = [...clientGraph(entries).keys()].map(rel).sort();
      console.log(`${route}: ${files.length} client files`);
      for (const f of files) console.log(`  ${f}`);
    }
  }
  const violations = [
    ...findViolations(),
    ...findViolations(APP_ROUTES, { forbidden: CATALOG_MODULES }),
  ];
  // One line per route and module family is enough to find the culprit.
  const shown = new Set();
  for (const v of violations) {
    const firstI18n = v.chain.findIndex((f) => f.startsWith("src/i18n/"));
    const key = `${v.route} ${v.chain.slice(0, firstI18n + 1).join(">")}`;
    if (shown.has(key)) continue;
    shown.add(key);
    console.error(`${v.route}: ${v.file}\n  via ${v.chain.join("\n   -> ")}`);
  }
  if (violations.length) {
    console.error(
      `\nclient-graph: ${violations.length} catalog module(s) reach client JS. On a marketing page, give the client component its texts as props or move the constant it needs into a module without i18n imports (#1293). In the app, read texts with useTranslations, syncT or sharedT.`,
    );
    process.exit(1);
  }
  console.log("client-graph: no text catalogs in client JS");
}
