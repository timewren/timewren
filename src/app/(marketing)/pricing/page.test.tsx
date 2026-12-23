import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("@/components/marketing/PlanComparison.css", () => ({}));
const play = vi.hoisted(() => ({ live: true }));
vi.mock("@/lib/app-stores", async (original) => ({
  ...(await original<typeof import("@/lib/app-stores")>()),
  playStoreUrl: () =>
    play.live ? "https://play.google.com/store/apps/details?id=x" : undefined,
}));
afterEach(() => vi.resetModules());

it.each([
  [true, "iPhone, iPad og Android", 3],
  [false, "iPhone og iPad", 0],
] as const)(
  "prissiden nævner Android, når appen er i Google Play (%s)",
  async (live, apps, android) => {
    play.live = live;
    const { default: PricingPage } = await import("./page");
    const html = renderToStaticMarkup(<PricingPage />);
    // Privat-planen, sammenligningen og linjen under planerne.
    expect(html.split(apps).length - 1).toBe(3);
    expect(html.split("Android").length - 1).toBe(android);
  },
);
