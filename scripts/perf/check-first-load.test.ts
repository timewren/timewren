import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AFTER_GZIP,
  BEFORE_GZIP,
  BUDGETS,
  CATALOG_CHUNK_GZIP,
  CATALOG_HIT_LIMIT,
  catalogHits,
  catalogMarkers,
  measurePage,
  overBudget,
  ROUTE_BUDGETS,
  routeScripts,
  scriptSources,
} from "./check-first-load.mjs";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "first-load-"));
  mkdirSync(join(dir, "chunks"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const KB = 1024;
/** Incompressible bytes, so the gzip size stays close to the raw size. */
function chunk(name: string, bytes: number) {
  writeFileSync(join(dir, "chunks", name), randomBytes(bytes));
}

describe("scriptSources", () => {
  it("takes /_next/static scripts once, without query or other scripts", () => {
    const html = [
      '<script src="/_next/static/chunks/a.js" async=""></script>',
      '<script async src="/_next/static/chunks/b.js?dpl=x"></script>',
      '<script src="/_next/static/chunks/a.js"></script>',
      '<script src="/runtime-config.js"></script>',
      '<script src="https://stats.example/s.js"></script>',
      "<script>self.__next_f.push([1])</script>",
    ].join("");
    expect(scriptSources(html)).toEqual([
      "/_next/static/chunks/a.js",
      "/_next/static/chunks/b.js",
    ]);
  });
});

describe("routeScripts", () => {
  it("reads a route's first-load chunks from the build's bundle stats", () => {
    const stats = [
      {
        route: "/dashboard",
        firstLoadChunkPaths: [
          ".next/static/chunks/a.js",
          "/ci/work/.next/static/chunks/b.js",
        ],
      },
    ];
    expect(routeScripts(stats, "/dashboard")).toEqual([
      "/_next/static/chunks/a.js",
      "/_next/static/chunks/b.js",
    ]);
    expect(routeScripts(stats, "/admin")).toBeNull();
  });

  it("covers the app, the portal, the admin and two pages with a form", () => {
    expect(ROUTE_BUDGETS.map((b) => b.route)).toEqual([
      "/dashboard",
      "/admin",
      "/portal",
      "/contact",
      "/minutter-til-timer",
    ]);
  });
});

describe("measurePage and overBudget", () => {
  const html =
    '<script src="/_next/static/chunks/small.js"></script><script src="/_next/static/chunks/big.js"></script>';

  it("sums raw and gzip bytes of the page's scripts", () => {
    chunk("small.js", 10 * KB);
    chunk("big.js", 30 * KB);
    const m = measurePage(html, dir);
    expect(m.raw).toBe(40 * KB);
    expect(m.chunks.map((c: { src: string }) => c.src)).toEqual([
      "/_next/static/chunks/small.js",
      "/_next/static/chunks/big.js",
    ]);
    // Random bytes do not compress: gzip is within a few hundred bytes of raw.
    expect(m.gzip).toBeGreaterThan(40 * KB);
    expect(m.gzip).toBeLessThan(41 * KB);
  });

  it("fails a page over its total and a chunk over the chunk limit", () => {
    chunk("small.js", 10 * KB);
    chunk("big.js", 30 * KB);
    const m = measurePage(html, dir);
    const budget = { page: "p", html: "x.html", totalGzip: 50 * KB };
    expect(overBudget(budget, m, 35 * KB)).toEqual([]);
    expect(overBudget({ ...budget, totalGzip: 40 * KB }, m, 35 * KB)).toEqual([
      expect.stringMatching(
        /^p: 40\.\d KB gzip first-load JS, budget 40\.0 KB$/,
      ),
    ]);
    expect(overBudget(budget, m, 29 * KB)).toEqual([
      expect.stringMatching(
        /^p: \/_next\/static\/chunks\/big\.js is 30\.\d KB gzip/,
      ),
    ]);
  });

  it("throws when the HTML points at a script the build does not have", () => {
    expect(() => measurePage(html, dir)).toThrow(/small\.js is not in/);
  });
});

describe("catalog markers", () => {
  const messages = join(__dirname, "../../src/i18n/messages");
  const markers = catalogMarkers(messages);

  it("finds the texts the issue found in the production chunk", () => {
    for (const text of [
      "Klippekort med registreret forbrug kan ikke slettes",
      "CSV bruger semikolon og dansk decimalkomma",
    ])
      expect(markers.some((m) => m.startsWith(text))).toBe(true);
    expect(markers.length).toBeGreaterThan(100);
  });

  it("leaves out texts the marketing layout sends in the forms namespace", () => {
    const fake = mkdtempSync(join(tmpdir(), "markers-"));
    try {
      for (const locale of ["da", "en"]) {
        mkdirSync(join(fake, locale));
        const shared = `Shared sentence long enough to count, ${locale}`;
        const own = `Only in the app catalog, long enough, ${locale}`;
        writeFileSync(
          join(fake, locale, "forms.json"),
          JSON.stringify({ a: shared }),
        );
        writeFileSync(
          join(fake, locale, "serverSync.json"),
          JSON.stringify({ e: { shared, own, short: "Too short" } }),
        );
        writeFileSync(
          join(fake, locale, "enterpriseReports.json"),
          JSON.stringify({ q: 'Has "quotes" so it is left out, sure' }),
        );
      }
      expect(catalogMarkers(fake).sort()).toEqual([
        "Only in the app catalog, long enough, da",
        "Only in the app catalog, long enough, en",
      ]);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });

  it("fails a chunk at the hit limit and not below it", () => {
    const html = '<script src="/_next/static/chunks/c.js"></script>';
    const budget = { page: "p", html: "x.html", totalGzip: 999 * KB };
    const some = markers.slice(0, CATALOG_HIT_LIMIT);
    expect(catalogHits(`x${some.join("|")}x`, markers)).toBe(CATALOG_HIT_LIMIT);

    writeFileSync(join(dir, "chunks", "c.js"), some.slice(1).join("\n"));
    expect(overBudget(budget, measurePage(html, dir, markers))).toEqual([]);

    writeFileSync(join(dir, "chunks", "c.js"), some.join("\n"));
    expect(overBudget(budget, measurePage(html, dir, markers))).toEqual([
      `p: /_next/static/chunks/c.js contains ${CATALOG_HIT_LIMIT} serverSync/enterpriseReports texts`,
    ]);
  });
});

describe("BUDGETS", () => {
  it("covers both brands' front pages and an Ads landing page", () => {
    expect(BUDGETS.map((b) => b.html)).toEqual([
      "index.html",
      "lp/klippekort.html",
      "timewren-site/en.html",
    ]);
  });

  it("stays at least 100 KB under production before #1293", () => {
    for (const b of BUDGETS) {
      const before = b.page.startsWith("timewren")
        ? BEFORE_GZIP.timewren
        : BEFORE_GZIP.timetrack;
      expect(b.totalGzip).toBeLessThan(before - 100 * KB);
      expect(b.totalGzip).toBeLessThan(before - CATALOG_CHUNK_GZIP + 150 * KB);
    }
  });

  it("stays within 25 % of the measured size after #1293", () => {
    for (const b of BUDGETS) {
      const after = b.page.startsWith("timewren")
        ? AFTER_GZIP.timewren
        : AFTER_GZIP.timetrack;
      expect(b.totalGzip).toBeGreaterThan(after);
      expect(b.totalGzip).toBeLessThanOrEqual(after * 1.25);
    }
  });
});
