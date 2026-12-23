import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ArbejdsdageMonthPage } from "@/components/marketing/ArbejdsdageMonthPage";
import { ArbejdsdagePage } from "@/components/marketing/ArbejdsdagePage";
import { ArbejdstimerYearPage } from "@/components/marketing/ArbejdstimerYearPage";
import { ARBEJDSDAGE_YEARS } from "@/lib/marketing/arbejdsdage-seo";
import Hours from "./(marketing)/arbejdstimer-beregner/page";
import Monthly from "./(marketing)/arbejdstimer-pr-maaned/page";
import Flex from "./(marketing)/flextid-beregner/page";
import Overtime from "./(marketing)/overarbejde-beregner/page";

// Kun de relaterede links tælles; resten af rammen (navigation, footer) er
// ens på alle sider og linker ikke til de to beregnere.
vi.mock("@/components/marketing/SEOPageLayout", async () => {
  const { createElement: h } = await import("react");
  return {
    SEOPageLayout: ({
      relatedLinks = [],
    }: {
      relatedLinks?: { href: string }[];
    }) =>
      h(
        "ul",
        null,
        relatedLinks.map((l) => h("li", { key: l.href }, l.href)),
      ),
  };
});
vi.mock("@/components/marketing/SeoCalculatorPage", async () => {
  const { createElement: h } = await import("react");
  return {
    seoCalculatorMetadata: () => ({}),
    SeoCalculatorPage: ({
      tool,
    }: {
      tool: { related: { href: string }; extraLinks?: { href: string }[] };
    }) =>
      h(
        "ul",
        null,
        [tool.related, ...(tool.extraLinks ?? [])].map((l) =>
          h("li", { key: l.href }, l.href),
        ),
      ),
  };
});

const pages: ReactElement[] = [
  ...ARBEJDSDAGE_YEARS.flatMap((year) => [
    createElement(ArbejdsdagePage, { key: `ArbejdsdagePage-${year}`, year }),
    createElement(ArbejdstimerYearPage, {
      key: `ArbejdstimerYearPage-${year}`,
      year,
    }),
    createElement(ArbejdsdageMonthPage, { key: `m-${year}`, year, month: 0 }),
  ]),
  createElement(Hours, { key: "Hours" }),
  createElement(Monthly, { key: "Monthly" }),
  createElement(Flex, { key: "Flex" }),
  createElement(Overtime, { key: "Overtime" }),
];
const rendered = pages.map((page) => renderToStaticMarkup(page));

describe("interne links til de mest sete beregnere", () => {
  it.each(["/timeloen-beregner", "/minutter-til-timer"])(
    "alle kalender- og timesider linker til %s",
    (path) => {
      const missing = pages.filter(
        (_, i) => !rendered[i].includes(`<li>${path}</li>`),
      );
      expect(missing.map((page) => page.key)).toEqual([]);
    },
  );
});
