import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ui from "@/i18n/timewren-site/pages/ui.json";
import { TIMEWREN_TRIAL_DAYS } from "@/lib/billing/timewren-stripe";
import { formatPrice, timewrenPlans } from "../timewren-pricing";
import { SITE_LOCALES } from "../timewren-site";
import { RAW_SITE_MESSAGES } from "../timewren-site-copy";

vi.mock("@/components/marketing/PlanComparison.css", () => ({}));
vi.mock(
  "@/app/(timewren)/timewren-site/[locale]/calculators/calculators.css",
  () => ({}),
);
vi.mock(
  "@/app/(timewren)/timewren-site/[locale]/[...path]/landing.css",
  () => ({}),
);
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));

const params = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

// De samme fakta om TimeWren Cloud på alle sider: gratis plan uden kort,
// prøven startes i appen med kort, og prisen kommer fra koden.
describe("fakta om TimeWren Cloud", () => {
  it.each(["en", "de", "es"] as const)(
    "landingssiden siger, hvornår prøven starter (%s)",
    async (locale) => {
      const { default: Landing } = await import(
        "@/app/(timewren)/timewren-site/[locale]/[...path]/page"
      );
      const html = renderToStaticMarkup(
        await Landing(params({ locale, path: ["alternatives", "toggl"] })),
      );
      expect(ui[locale].trialNote).toContain("{days}");
      expect(html).toContain(
        ui[locale].trialNote.replace("{days}", String(TIMEWREN_TRIAL_DAYS)),
      );
    },
  );

  it.each(["en", "de", "es"] as const)(
    "beregneroversigten har ét roligt link til Cloud (%s)",
    async (locale) => {
      const { default: Page } = await import(
        "@/app/(timewren)/timewren-site/[locale]/calculators/[[...slug]]/page"
      );
      const html = renderToStaticMarkup(
        await Page(params({ locale, slug: [] })),
      );
      const main = html.slice(
        html.indexOf("<article"),
        html.indexOf("</article>"),
      );
      expect(
        main.match(
          /href="[^"]*\/register"[^>]*data-signup-location="calculators"/g,
        ),
      ).toHaveLength(1);
    },
  );

  it.each([...SITE_LOCALES])(
    "forsiden viser gratis plan og laveste pris fra koden (%s)",
    async (locale) => {
      const { default: Home } = await import(
        "@/app/(timewren)/timewren-site/[locale]/page"
      );
      const html = renderToStaticMarkup(await Home(params({ locale })));
      const from = Math.min(
        ...timewrenPlans()
          .filter((p) => p.tier !== "free")
          .map((p) => p.monthly.EUR),
      );
      const rows = (
        RAW_SITE_MESSAGES[locale] as {
          home: { compare: { rows: string[][] } };
        }
      ).home.compare.rows;
      expect(rows[0][2]).toContain("{from}");
      expect(html).toContain(
        rows[0][2].replace("{from}", formatPrice(locale, "EUR", from)),
      );
      expect(html).not.toContain("{from}");
      // TimeTrack har ikke skiftet navn (docs/BRAND.md).
      expect(html).not.toMatch(
        /under a new name|under et nyt navn|unter neuem Namen|con otro nombre/,
      );
    },
  );
});
