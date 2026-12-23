import { readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));

// Påstande om konkurrenter skal kunne efterprøves: dato, kilder på deres egne
// sider og et ærligt svar på, hvornår de passer bedre.
const pages = readdirSync("src/app/(marketing)").filter((d) =>
  d.endsWith("-alternativ"),
);

describe("sammenligningssiderne", () => {
  it("dækker alle 12 sider", () => expect(pages).toHaveLength(12));

  it.each(pages)(
    "%s viser dato, kilder og hvornår den anden passer bedre",
    async (slug) => {
      const { default: Page } = await import(`./${slug}/page.tsx`);
      const html = renderToStaticMarkup(<Page />);
      expect(html).toMatch(/Sammenligningen er lavet \d{1,2}\. [a-zæøå]+ 2026/);
      const sources = html.slice(html.indexOf('id="kilder"'));
      expect(sources).toMatch(
        /<a href="https:\/\/[^"]+" rel="nofollow noopener"/,
      );
      expect(html).toMatch(/Hvornår passer [^<]+ bedre\?<\/h2><ul[^>]*><li/);
      // Danske betegnelser (docs/BRAND.md) og ingen udokumenterbare løfter.
      expect(html).not.toMatch(
        /Browser extension|Rate history|Advanced reporting|auto-lookup|og mere til|Moderne UI/,
      );
    },
  );
});
