import { describe, expect, it } from "vitest";
import { checkSite, parsePage, readSitemap } from "./site-rules.mjs";

const ORIGIN = "https://timetrack.dk";

type Site = Record<string, { head?: string; body?: string }>;

const html = (path: string, { head, body }: Site[string]) =>
  `<html><head>${
    head ??
    `<title>Title ${path}</title><meta name="description" content="About ${path}"/><link rel="canonical" href="${ORIGIN}${path === "/" ? "" : path}"/>`
  }</head><body>${body ?? `<h1>Heading ${path}</h1>`}</body></html>`;

const links = (...hrefs: string[]) =>
  hrefs.map((href) => `<a href="${href}">x</a>`).join("");

function check(site: Site, extra: Record<string, unknown> = {}) {
  const pages = Object.entries(site).map(([path, page]) =>
    parsePage(path, html(path, page), ORIGIN),
  );
  return checkSite({
    origin: ORIGIN,
    sitemap: Object.keys(site),
    pages,
    exists: (path: string) => path in site,
    ...extra,
  }) as string[];
}

const good: Site = {
  "/": { body: `<h1>Front</h1>${links("/a", `${ORIGIN}/b`, "#top")}` },
  "/a": {},
  "/b": { body: `<h1>B</h1>${links("https://example.com/dead", "/a?x=1#y")}` },
};

describe("site rules", () => {
  it("accepts a site that follows them", () => {
    expect(check(good)).toEqual([]);
  });

  it("reads one page", () => {
    const page = parsePage(
      "/a",
      `<head><title>K&amp;B | TimeTrack</title></head><svg><title>Icon</title></svg><h1>Hent <b>nu</b></h1><script>"<a href='/no'>"</script>`,
      ORIGIN,
    );
    expect(page).toMatchObject({
      title: "K&B | TimeTrack",
      h1: ["Hent nu"],
      links: [],
      noindex: false,
    });
  });

  it.each([
    [
      "the same title twice",
      {
        "/b": {
          head: `<title>Title /a</title><meta name="description" content="b"/><link rel="canonical" href="${ORIGIN}/b"/>`,
        },
      },
      "same title on /a, /b: title /a",
    ],
    [
      "the same description twice",
      {
        "/b": {
          head: `<title>b</title><meta name="description" content="About /a"/><link rel="canonical" href="${ORIGIN}/b"/>`,
        },
      },
      "same description on /a, /b: about /a",
    ],
    [
      "the same h1 twice",
      { "/b": { body: "<h1>Heading /a</h1>" } },
      "same h1 on /a, /b: heading /a",
    ],
    [
      "two h1",
      { "/b": { body: "<h1>One</h1><h1>Two</h1>" } },
      "2 h1 (expected one): /b",
    ],
    [
      "a dead link",
      { "/b": { body: `<h1>B</h1>${links("/gone")}` } },
      "/b links to a dead page: /gone",
    ],
    [
      "a noindex page in the sitemap",
      {
        "/b": {
          head: `<title>b</title><meta name="robots" content="noindex, follow"/><meta name="description" content="b"/><link rel="canonical" href="${ORIGIN}/b"/>`,
        },
      },
      "sitemap lists a noindex page: /b",
    ],
    [
      "a canonical to another page",
      {
        "/b": {
          head: `<title>b</title><meta name="description" content="b"/><link rel="canonical" href="${ORIGIN}/a"/>`,
        },
      },
      `canonical is ${ORIGIN}/a: /b`,
    ],
    [
      "a canonical on another host",
      {
        "/b": {
          head: `<title>b</title><meta name="description" content="b"/><link rel="canonical" href="https://app.timetrack.dk/b"/>`,
        },
      },
      "canonical is https://app.timetrack.dk/b: /b",
    ],
    [
      "a canonical without https",
      {
        "/b": {
          head: `<title>b</title><meta name="description" content="b"/><link rel="canonical" href="http://timetrack.dk/b"/>`,
        },
      },
      "canonical is http://timetrack.dk/b: /b",
    ],
    ["an orphan page", { "/c": {} }, "no links lead to /c from the front page"],
  ] as [string, Site, string][])("reports %s", (_name, change, problem) => {
    expect(check({ ...good, ...change })).toEqual([problem]);
  });

  it("reports redirected addresses in the sitemap and in links", () => {
    expect(check(good, { redirects: ["/a"] })).toEqual([
      "sitemap lists a redirect: /a",
      "/ links to a redirect: /a",
      "/b links to a redirect: /a",
    ]);
  });

  it("reports a sitemap address without a page, but allows per-request pages", () => {
    const { "/a": _a, ...rest } = good;
    const site = { sitemap: ["/", "/a", "/b"], exists: () => true };
    expect(check(rest, site)).toEqual([
      "sitemap lists a page that does not exist: /a",
    ]);
    expect(check(rest, { ...site, dynamic: ["/a"] })).toEqual([]);
  });

  it("reports a sitemap address on another host", () => {
    const xml = `<loc>${ORIGIN}</loc><loc>https://app.timetrack.dk/a</loc>`;
    expect(readSitemap(xml, ORIGIN)).toEqual({
      paths: ["/", "/a"],
      problems: ["sitemap lists another host: https://app.timetrack.dk/a"],
    });
  });

  it("reports an indexable page that is not in the sitemap", () => {
    const sitemap = ["/", "/a", "/b"];
    const linked: Site = {
      ...good,
      "/b": { body: `<h1>B</h1>${links("/c")}` },
      "/c": {},
    };
    const missing = "indexable page is not in the sitemap: /c";
    expect(check(linked, { sitemap })).toEqual([missing]);
    expect(check({ ...good, "/c": {} }, { sitemap })).toEqual([
      missing,
      "no links lead to /c from the front page",
    ]);
    // Rendered per request: no HTML to read, so it has to be listed too.
    expect(
      check(good, { sitemap, dynamic: ["/c"], exists: () => true }),
    ).toContain(missing);
    expect(check(linked, { sitemap, leftOut: { "/c": "why" } })).toEqual([]);
    const noindex = `<title>c</title><meta name="robots" content="noindex"/>`;
    const hidden = { ...linked, "/c": { head: noindex } };
    expect(check(hidden, { sitemap })).toEqual([]);
    expect(check(hidden, { sitemap, leftOut: { "/c": "why" } })).toEqual([
      "left out of the sitemap for no reason: /c",
    ]);
  });

  it("allows three clicks from the front page, not four", () => {
    const chain: Site = {
      "/": { body: `<h1>0</h1>${links("/1")}` },
      "/1": { body: `<h1>1</h1>${links("/2")}` },
      "/2": { body: `<h1>2</h1>${links("/3")}` },
      "/3": {},
    };
    expect(check(chain)).toEqual([]);
    expect(
      check({
        ...chain,
        "/3": { body: `<h1>3</h1>${links("/4")}` },
        "/4": {},
      }),
    ).toEqual(["/4 is 4 clicks from the front page"]);
  });
});
