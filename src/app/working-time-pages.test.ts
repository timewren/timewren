import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Blog, {
  metadata as blogMeta,
} from "./(marketing)/blog/tidsregistrering-lov-danmark/page";
import Product, {
  metadata as productMeta,
} from "./(marketing)/tidsregistrering/page";
import Guide, {
  metadata as guideMeta,
} from "./(marketing)/tidsregistrering-lovkrav/page";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("@/components/marketing/SEOPageLayout", async () => {
  const { createElement: h } = await import("react");
  return {
    SEOPageLayout: (p: {
      title: ReactNode;
      relatedLinks?: { href: string }[];
      children: ReactNode;
    }) =>
      h(
        "main",
        null,
        h("h1", null, p.title),
        p.children,
        p.relatedLinks?.map((l) => h("a", { key: l.href, href: l.href })),
      ),
  };
});

const URLS = {
  product: "/tidsregistrering",
  guide: "/tidsregistrering-lovkrav",
  blog: "/blog/tidsregistrering-lov-danmark",
};
const pages = {
  product: renderToStaticMarkup(createElement(Product)),
  guide: renderToStaticMarkup(createElement(Guide)),
  blog: renderToStaticMarkup(createElement(Blog)),
};
const h1 = (html: string) => html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1] ?? "";

describe("de tre sider om tidsregistreringsloven", () => {
  it("har hver sin søgning i titel og H1", () => {
    const titles = [productMeta, guideMeta, blogMeta].map((m) =>
      JSON.stringify(m.title),
    );
    expect(new Set(titles).size).toBe(3);
    expect(h1(pages.product)).toContain("system");
    expect(h1(pages.guide)).toContain("Lovkrav");
    expect(h1(pages.blog)).toContain("freelance");
    expect(titles[0]).not.toMatch(/regler|krav|lov/i);
    expect(titles[2]).toMatch(/freelance/i);
  });

  it("linker til hinanden", () => {
    for (const [name, html] of Object.entries(pages)) {
      for (const [other, url] of Object.entries(URLS)) {
        if (name !== other)
          expect(html, `${name} → ${other}`).toContain(`href="${url}"`);
      }
    }
  });

  it("henviser til lovteksten på alle tre", () => {
    for (const html of Object.values(pages))
      expect(html).toContain("retsinformation.dk/eli/lta/2024/982");
    expect(pages.guide).toContain("retsinformation.dk/eli/lta/2026/442");
  });
});
