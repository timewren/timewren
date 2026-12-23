import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArbejdsdageMonthPage } from "@/components/marketing/ArbejdsdageMonthPage";
import { BLOG_POSTS } from "@/lib/marketing/blog-posts";
import sitemap from "./sitemap";

// Har en CSS-import, som testmiljøet ikke kan bygge.
vi.mock("@/components/marketing/PlanComparison", () => ({
  PlanComparison: () => null,
}));
vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("@/components/marketing/SEOPageLayout", async () => {
  const { createElement: h } = await import("react");
  return {
    SEOPageLayout: (p: { children: ReactNode }) => h("main", null, p.children),
  };
});

type PageModule = {
  default: unknown;
  metadata?: Metadata;
  generateMetadata?: (p: {
    params: Promise<unknown>;
    searchParams: Promise<unknown>;
  }) => Promise<Metadata>;
};

const modules = import.meta.glob<PageModule>("./**/page.tsx");

async function metadataFor(path: string): Promise<Metadata> {
  const month = path.match(/^\/(arbejdsdage-\d{4})\/(\w+)$/);
  const file = month
    ? `./(marketing)/${month[1]}/[maaned]/page.tsx`
    : `./(marketing)${path === "/" ? "" : path}/page.tsx`;
  const mod = await modules[file]?.();
  if (!mod) throw new Error(`Ingen side for ${path}`);
  if (mod.metadata) return mod.metadata;
  return (
    (await mod.generateMetadata?.({
      params: Promise.resolve({ maaned: month?.[2] }),
      searchParams: Promise.resolve({}),
    })) ?? {}
  );
}

/** Brødkrummernes adresser fra JSON-LD i den renderede HTML. */
function breadcrumbs(html: string): { name: string; item: string }[] {
  const lists = [
    ...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g),
  ]
    .map((m) => JSON.parse(m[1]))
    .filter((ld) => ld["@type"] === "BreadcrumbList");
  expect(lists).toHaveLength(1);
  return lists[0].itemListElement;
}

describe("canonical og brødkrummer", () => {
  let paths: string[];
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
    paths = sitemap().map((e) => new URL(e.url).pathname);
  });
  afterEach(() => vi.unstubAllEnvs());

  function expectCrumbs(html: string, self: string) {
    const items = breadcrumbs(html);
    expect(items.at(-1)?.item).toBe(`https://timetrack.dk${self}`);
    for (const { name, item } of items) {
      const url = new URL(item);
      expect(url.origin).toBe("https://timetrack.dk");
      expect(paths, item).toContain(url.pathname);
      // Stien skal også kunne ses på siden.
      expect(html).toContain(name);
    }
  }

  it("hver HTML-side i sitemappet har sin egen canonical", async () => {
    const wrong: string[] = [];
    for (const path of paths.filter((p) => !p.endsWith(".txt"))) {
      const canonical = (
        await metadataFor(path).catch((e) => {
          throw new Error(`${path}: ${e.stack}`);
        })
      ).alternates?.canonical;
      if (canonical !== path) wrong.push(`${path} → ${String(canonical)}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it.each(BLOG_POSTS.map((p) => p.slug))(
    "blogindlægget %s har brødkrummer",
    async (slug) => {
      const file = `./(marketing)/blog/${slug}/page.tsx`;
      expect(existsSync(join(__dirname, file))).toBe(true);
      const Page = (await modules[file]()).default as () => ReactNode;
      expectCrumbs(renderToStaticMarkup(createElement(Page)), `/blog/${slug}`);
    },
  );

  it("månedssiderne har brødkrummer", () => {
    expectCrumbs(
      renderToStaticMarkup(
        createElement(ArbejdsdageMonthPage, { year: 2027, month: 2 }),
      ),
      "/arbejdsdage-2027/marts",
    );
  });
});
