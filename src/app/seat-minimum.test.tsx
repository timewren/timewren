import type { ReactElement, ReactNode } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import { PlanRows } from "@/components/marketing/PlanRows";
import {
  BUSINESS_SEAT_PRICE_MONTHLY,
  includedSeatsForTier,
  TEAM_SEAT_PRICE_MONTHLY,
} from "@/lib/config";
import { PLAN_PRICES, type PlanKey } from "@/lib/marketing/pricing-copy";
import Belaegningsgrad from "./(marketing)/belaegningsgrad-beregner/page";
import Systemer from "./(marketing)/blog/tidsregistrering-medarbejdere-systemer/page";
import Gratis from "./(marketing)/gratis-tidsregistrering/page";
import Haandvaerker from "./(marketing)/timeregistrering-haandvaerker/page";
import Konsulent from "./(marketing)/timeregistrering-konsulent/page";

// Rammen kræver en RSC-server. Her skrives alt det ud, siden selv sender med.
vi.mock("@/components/marketing/SEOPageLayout", () => ({
  SEOPageLayout: ({
    subtitle,
    children,
    faqItems = [],
    jsonLd,
    ctaSubtitle,
  }: {
    subtitle?: string;
    children: ReactNode;
    faqItems?: { question: string; answer: ReactNode }[];
    jsonLd?: object | object[];
    ctaSubtitle?: string;
  }) => (
    <main>
      <p>{subtitle}</p>
      {children}
      {faqItems.map(({ question, answer }) => (
        <div key={question}>
          <p>{question}</p>
          <div>{answer}</div>
        </div>
      ))}
      <pre>{JSON.stringify(jsonLd)}</pre>
      <p>{ctaSubtitle}</p>
    </main>
  ),
}));
vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

/** Tekst og strukturerede data, uden tags. */
async function text(element: ReactElement) {
  const { prelude } = await prerender(element);
  return (await new Response(prelude).text())
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

const SEAT_PLANS = [
  { price: TEAM_SEAT_PRICE_MONTHLY, seats: includedSeatsForTier("team") },
  {
    price: BUSINESS_SEAT_PRICE_MONTHLY,
    seats: includedSeatsForTier("business"),
  },
];

/**
 * Priser pr. bruger, hvor minimum ikke står lige efter. Også skrevet samlet:
 * "49 eller 69 kr. pr. bruger (mindst 2 eller 5 brugere)".
 */
function withoutMinimum(html: string) {
  return SEAT_PLANS.flatMap(({ price, seats }) =>
    [
      ...html.matchAll(
        new RegExp(`\\b${price}( eller \\d+)? kr\\. pr\\. bruger`, "g"),
      ),
    ]
      .map((m) => html.slice(m.index, m.index + 75))
      .filter(
        (after) =>
          !new RegExp(
            `(mindst|min\\.).*\\b${seats}( eller \\d+)? brugere`,
          ).test(after),
      ),
  );
}

describe("mindste antal brugere ved priser pr. bruger", () => {
  it("står ved hver plan i PlanRows, der har et", async () => {
    const plans = Object.keys(PLAN_PRICES) as PlanKey[];
    const html = await text(<PlanRows plans={plans} />);
    for (const { price } of SEAT_PLANS)
      expect(html).toContain(`${price} kr. pr. bruger`);
    expect(withoutMinimum(html)).toEqual([]);
  });

  it.each([
    ["/gratis-tidsregistrering", Gratis],
    ["/timeregistrering-haandvaerker", Haandvaerker],
    ["/timeregistrering-konsulent", Konsulent],
    ["/belaegningsgrad-beregner", Belaegningsgrad],
    ["/blog/tidsregistrering-medarbejdere-systemer", Systemer],
  ])("står ved hver pris på %s", async (_path, Page) => {
    const html = await text(<Page />);
    expect(html).toMatch(/kr\. pr\. bruger/);
    expect(withoutMinimum(html)).toEqual([]);
  });
});
