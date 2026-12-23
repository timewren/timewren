#!/usr/bin/env node
/**
 * Checks the marketing pages of a finished build (`npm run build` first):
 * unique titles, descriptions and h1, canonical, no dead internal links or
 * links to redirects, no orphan pages, at most three clicks from the front
 * page, a sitemap without noindex or redirected addresses, and no indexable
 * marketing page missing from it.
 *
 * Reads files in .next only: no server, no network.
 *
 *   npm run check:site
 *   node scripts/seo/check-site.mjs <path to .next> [--titles]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkSite, parsePage, readSitemap } from "./site-rules.mjs";

/** Indexable pages that are not in the sitemap on purpose, with the reason. */
const LEFT_OUT = {};

const args = process.argv.slice(2);
const root = args.find((arg) => !arg.startsWith("--")) ?? ".next";
const app = join(root, "server/app");
const read = (path) => readFileSync(join(root, path), "utf8");
const json = (path) => JSON.parse(read(path));

// The address the build was made for, never the one found in its own output.
const { origin } = new URL(
  process.env.NEXT_PUBLIC_MARKETING_URL || "https://timetrack.dk",
);
const { paths: sitemap, problems: hostProblems } = readSitemap(
  read("server/app/sitemap.xml.body"),
  origin,
);

const file = (path) => join(app, `${path === "/" ? "/index" : path}.html`);
const routes = json("routes-manifest.json");
const prerender = json("prerender-manifest.json");
const redirects = routes.redirects.filter((r) => !r.internal);
const staticRoutes = new Set(routes.staticRoutes.map((r) => r.page));
// A dynamic route only answers for paths that were not built if it has a
// fallback; dynamicParams = false gives 404. /[...notFound] matches everything
// and is the 404 page.
const dynamicRoutes = routes.dynamicRoutes.filter(
  (r) =>
    !r.page.startsWith("/[") &&
    prerender.dynamicRoutes[r.page]?.fallback !== false,
);

function exists(path) {
  const clean = decodeURIComponent(path);
  if (existsSync(file(clean)) || existsSync(join(app, `${clean}.body`)))
    return true;
  if (staticRoutes.has(clean)) return true;
  if (clean !== "/" && existsSync(join("public", clean))) return true;
  return dynamicRoutes.some((r) => new RegExp(r.regex).test(clean));
}

// Every marketing page, also those a [slug] route built.
const marketing = new Set(
  Object.entries(json("app-path-routes-manifest.json"))
    .filter(
      ([entry]) => entry.startsWith("/(marketing)/") && entry.endsWith("/page"),
    )
    .map(([, path]) => path),
);
const built = Object.entries(prerender.routes)
  .filter(([, route]) => marketing.has(route.srcRoute))
  .map(([path]) => path);
const paths = new Set([...sitemap, ...marketing, ...built]);
const pages = [...paths]
  .filter((path) => existsSync(file(path)))
  .map((path) => parsePage(path, readFileSync(file(path), "utf8"), origin));
const linked = new Set(pages.flatMap((page) => page.links));

const problems = [
  ...hostProblems,
  ...checkSite({
    origin,
    sitemap,
    pages,
    dynamic: [...paths].filter(
      (path) => staticRoutes.has(path) && !existsSync(file(path)),
    ),
    leftOut: LEFT_OUT,
    redirects: [...linked, ...paths].filter((path) =>
      redirects.some((r) => new RegExp(r.regex).test(path)),
    ),
    exists,
  }),
];

if (args.includes("--titles")) {
  for (const page of pages.sort((a, b) => a.path.localeCompare(b.path)))
    console.log(`${page.path}\t${page.title}`);
}
if (readdirSync(app).length === 0 || pages.length < sitemap.length / 2)
  problems.push(`only ${pages.length} built pages found in ${app}`);
for (const problem of problems) console.error(`- ${problem}`);
console.error(
  `check:site: ${problems.length} problems in ${pages.length} pages (${sitemap.length} in the sitemap)`,
);
process.exit(problems.length ? 1 : 0);
