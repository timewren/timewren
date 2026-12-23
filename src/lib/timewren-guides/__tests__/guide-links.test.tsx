import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  CalculatorLink,
  GuideCta,
} from "@/components/timewren-site/GuideParts";
import { guideLocales, listGuides } from "../content";

vi.mock("@/lib/brands/timewren-site", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/brands/timewren-site")>()),
  SITE_PAGES: ["/calculators/work-hours"],
  pageLocales: () => ["en", "de"],
}));

describe("guide links", () => {
  it.each(guideLocales().flatMap((locale) => listGuides(locale)))(
    "attributes the trial to $slug",
    (guide) => {
      const html = renderToStaticMarkup(<GuideCta guide={guide} />);
      expect(html.match(/href="\/register[^"]*"/g)).toEqual([
        `href="/register?kilde=${guide.slug}"`,
      ]);
      expect(html).toContain(`data-signup-location="${guide.slug}"`);
      expect(guide.body).not.toContain("/register");
    },
  );

  it("only links to available calculators in the article language", () => {
    expect(
      renderToStaticMarkup(
        <CalculatorLink locale="de" tool="work-hours">
          Zeit
        </CalculatorLink>,
      ),
    ).toBe('<a href="/de/calculators/work-hours">Zeit</a>');
    expect(
      renderToStaticMarkup(
        <CalculatorLink locale="da" tool="work-hours">
          Tid
        </CalculatorLink>,
      ),
    ).toBe("Tid");
    expect(
      renderToStaticMarkup(
        <CalculatorLink locale="en" tool="hourly-rate">
          Rate
        </CalculatorLink>,
      ),
    ).toBe("Rate");
  });
});
