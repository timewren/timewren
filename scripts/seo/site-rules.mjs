/**
 * The rules every page in the marketing sitemap must follow, as pure functions
 * over parsed pages. check-site.mjs feeds them the built HTML.
 */

const strip = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const attr = (tag, name) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]?.replace(/&amp;/g, "&");

/**
 * Paths in sitemap.xml, and a problem for every address on another host.
 */
export function readSitemap(xml, origin) {
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    (match) => new URL(match[1]),
  );
  return {
    paths: urls.map((url) => url.pathname),
    problems: urls
      .filter((url) => url.origin !== origin)
      .map((url) => `sitemap lists another host: ${url.href}`),
  };
}

/** Reads what the rules need from one page of server-rendered HTML. */
export function parsePage(path, html, origin) {
  const body = html
    .replace(/<script\b[\s\S]*?<\/script>/g, "")
    .replace(/<svg\b[\s\S]*?<\/svg>/g, "");
  const metas = body.match(/<meta\b[^>]*>/g) ?? [];
  const meta = (name) =>
    metas
      .filter((tag) => attr(tag, "name") === name)
      .map((tag) => strip(attr(tag, "content") ?? ""))[0] ?? "";
  const links = new Set();
  for (const tag of body.match(/<a\b[^>]*>/g) ?? []) {
    const href = attr(tag, "href");
    if (!href || href.startsWith("#")) continue;
    let url;
    try {
      url = new URL(href, `${origin}${path}`);
    } catch {
      links.add(href);
      continue;
    }
    if (url.origin === origin) links.add(url.pathname);
  }
  const canonical = (body.match(/<link\b[^>]*>/g) ?? []).filter(
    (tag) => attr(tag, "rel") === "canonical",
  );
  return {
    path,
    title: strip(/<title>([\s\S]*?)<\/title>/.exec(body)?.[1] ?? ""),
    description: meta("description"),
    h1: [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) =>
      strip(m[1]),
    ),
    canonical: canonical.map((tag) => attr(tag, "href") ?? ""),
    noindex: /noindex/.test(meta("robots")),
    links: [...links],
  };
}

function duplicates(pages, read, label) {
  const seen = new Map();
  for (const page of pages) {
    const value = read(page).toLowerCase();
    if (value) seen.set(value, [...(seen.get(value) ?? []), page.path]);
  }
  return [...seen]
    .filter(([, paths]) => paths.length > 1)
    .map(([value, paths]) => `same ${label} on ${paths.join(", ")}: ${value}`);
}

/**
 * @param origin    where the site lives, e.g. https://timetrack.dk
 * @param sitemap   every path in sitemap.xml
 * @param pages     parsed pages that have static HTML
 * @param dynamic   paths rendered per request (no HTML in the build)
 * @param leftOut   indexable pages kept out of the sitemap: { path: reason }
 * @param redirects paths that answer with a redirect
 * @param exists    true if the site answers 200 on the path
 */
export function checkSite({
  origin,
  sitemap,
  pages,
  dynamic = [],
  leftOut = {},
  redirects = [],
  exists,
  maxDepth = 3,
}) {
  const problems = [];
  const byPath = new Map(pages.map((page) => [page.path, page]));
  const moved = new Set(redirects);
  const perRequest = new Set(dynamic);

  if (sitemap.length === 0) problems.push("the sitemap is empty");
  for (const path of sitemap) {
    if (moved.has(path)) problems.push(`sitemap lists a redirect: ${path}`);
    const page = byPath.get(path);
    if (!page) {
      if (!perRequest.has(path) && !moved.has(path))
        problems.push(`sitemap lists a page that does not exist: ${path}`);
      continue;
    }
    if (page.noindex) problems.push(`sitemap lists a noindex page: ${path}`);
    if (!page.title) problems.push(`no title: ${path}`);
    if (!page.description) problems.push(`no description: ${path}`);
    if (page.h1.length !== 1 || !page.h1[0])
      problems.push(`${page.h1.length} h1 (expected one): ${path}`);
    // The front page may be written with or without the slash.
    const canonical = page.canonical.map((href) =>
      href === origin ? `${origin}/` : href,
    );
    if (canonical.length !== 1 || canonical[0] !== `${origin}${path}`)
      problems.push(
        `canonical is ${page.canonical.join(", ") || "missing"}: ${path}`,
      );
  }

  const inSitemap = new Set(sitemap);
  const unlisted = [
    ...pages.filter((page) => !page.noindex).map((page) => page.path),
    ...dynamic,
  ].filter((path) => !inSitemap.has(path) && !moved.has(path));
  const missing = unlisted.filter((path) => !Object.hasOwn(leftOut, path));
  for (const path of missing)
    problems.push(`indexable page is not in the sitemap: ${path}`);
  for (const path of Object.keys(leftOut)) {
    if (!unlisted.includes(path))
      problems.push(`left out of the sitemap for no reason: ${path}`);
  }

  const listed = pages.filter((page) => sitemap.includes(page.path));
  problems.push(
    ...duplicates(listed, (page) => page.title, "title"),
    ...duplicates(listed, (page) => page.description, "description"),
    ...duplicates(listed, (page) => page.h1[0] ?? "", "h1"),
  );

  for (const page of pages) {
    for (const link of page.links) {
      if (moved.has(link))
        problems.push(`${page.path} links to a redirect: ${link}`);
      else if (!exists(link))
        problems.push(`${page.path} links to a dead page: ${link}`);
    }
  }

  const depth = new Map([["/", 0]]);
  const queue = ["/"];
  for (let i = 0; i < queue.length; i++) {
    for (const link of byPath.get(queue[i])?.links ?? []) {
      if (depth.has(link)) continue;
      depth.set(link, depth.get(queue[i]) + 1);
      queue.push(link);
    }
  }
  for (const path of [...sitemap, ...missing]) {
    const clicks = depth.get(path);
    if (clicks === undefined)
      problems.push(`no links lead to ${path} from the front page`);
    else if (clicks > maxDepth)
      problems.push(`${path} is ${clicks} clicks from the front page`);
  }
  return problems;
}
