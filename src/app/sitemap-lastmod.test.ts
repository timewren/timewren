import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_LAST_UPDATED } from "@/lib/brands/timewren-site-copy";
import { siteSitemapXml } from "@/lib/brands/timewren-site-meta";
import { BLOG_POSTS } from "@/lib/marketing/blog-posts";
import { docsSitemapEntries } from "@/lib/timewren-docs/content";
import sitemap from "./sitemap";

describe("lastmod i sitemappene", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("afhænger ikke af, hvornår der bygges", () => {
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    const first = sitemap();
    const firstXml = siteSitemapXml(
      "https://timewren.com",
      docsSitemapEntries(),
    );
    vi.setSystemTime(new Date("2031-06-15T12:00:00Z"));
    expect(sitemap()).toEqual(first);
    expect(
      siteSitemapXml("https://timewren.com", docsSitemapEntries()),
    ).toEqual(firstXml);
    expect(JSON.stringify(first)).not.toContain("2030");
  });

  it("bruger blogindlæggets dato, og datoen matcher artiklens JSON-LD", () => {
    const byUrl = new Map(sitemap().map((e) => [e.url, e.lastModified]));
    for (const post of BLOG_POSTS) {
      const source = readFileSync(
        join(__dirname, `(marketing)/blog/${post.slug}/page.tsx`),
        "utf8",
      );
      const modified = source.match(/dateModified: "([\d-]+)"/)?.[1];
      expect(post.updated ?? post.date, post.slug).toBe(modified);
      expect(byUrl.get(`https://timetrack.dk/blog/${post.slug}`)).toBe(
        modified,
      );
    }
  });

  it("udelader feltet, når datoen ikke kendes, og har ikke llms.txt", () => {
    const entries = sitemap();
    expect(
      entries.find((e) => e.url === "https://timetrack.dk/pricing"),
    ).not.toHaveProperty("lastModified");
    expect(entries.map((e) => e.url)).not.toContain(
      "https://timetrack.dk/llms.txt",
    );
  });

  it("bruger de juridiske datoer og docs-frontmatter på timewren.com", () => {
    const xml = siteSitemapXml("https://timewren.com", docsSitemapEntries());
    const block = (path: string) =>
      xml
        .split("</url>")
        .find((u) => u.includes(`<loc>https://timewren.com${path}</loc>`)) ??
      "";
    expect(block("/privacy")).toContain(
      `<lastmod>${LEGAL_LAST_UPDATED.privacy}</lastmod>`,
    );
    expect(block("/de/terms")).toMatch(/<lastmod>2026-12-22<\/lastmod>/);
    expect(block("/docs/quickstart")).toMatch(/<lastmod>2026-11-10<\/lastmod>/);
    expect(block("/pricing")).not.toContain("<lastmod>");
  });
});
