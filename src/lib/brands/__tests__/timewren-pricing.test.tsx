import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
  PRIVAT_MAX_ACTIVE_CLIENTS,
} from "@/lib/billing/plan-gate";
import {
  BUSINESS_INCLUDED_SEATS,
  BUSINESS_MAX_SEATS,
  BUSINESS_SEAT_PRICE_MONTHLY,
  PRIVAT_PRICE_MONTHLY,
  SUBSCRIPTION_PRICE_MONTHLY,
  TEAM_INCLUDED_SEATS,
  TEAM_MAX_SEATS,
  TEAM_SEAT_PRICE_MONTHLY,
} from "@/lib/config";
import { timewrenPlans } from "../timewren-pricing";

vi.mock("@/components/marketing/PlanComparison.css", () => ({}));
vi.mock("next/font/google", () => ({
  Bricolage_Grotesque: () => ({ variable: "display" }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/lib/billing/plan-caps");
  vi.doUnmock("@/lib/config");
  vi.resetModules();
});

async function renderPricing(locale: string) {
  const mod = await import(
    "@/app/(timewren)/timewren-site/[locale]/pricing/page"
  );
  const el = await mod.default({ params: Promise.resolve({ locale }) });
  return renderToStaticMarkup(el);
}

/** Teksten i en plans række (navn, priser, brugere, kunder). */
function planRow(html: string, tier: string) {
  const m = html.match(new RegExp(`<li data-plan="${tier}">(.*?)</span></li>`));
  return (m?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

describe("TimeWren Cloud-priser: konfigurationen", () => {
  it("samme fem planer som TimeTrack, DKK og grænser fra billing-koden", () => {
    expect(timewrenPlans()).toEqual([
      {
        tier: "free",
        monthly: { EUR: 0, USD: 0, DKK: 0 },
        yearly: { EUR: 0, USD: 0, DKK: 0 },
        perUser: false,
        minUsers: 1,
        maxUsers: FREE_MAX_SEATS,
        maxActiveClients: FREE_MAX_ACTIVE_CLIENTS,
      },
      {
        tier: "privat",
        monthly: { EUR: 4, USD: 4, DKK: PRIVAT_PRICE_MONTHLY },
        yearly: { EUR: 40, USD: 40, DKK: PRIVAT_PRICE_MONTHLY * 10 },
        perUser: false,
        minUsers: 1,
        maxUsers: 1,
        maxActiveClients: PRIVAT_MAX_ACTIVE_CLIENTS,
      },
      {
        tier: "solo",
        monthly: { EUR: 11, USD: 12, DKK: SUBSCRIPTION_PRICE_MONTHLY },
        yearly: { EUR: 110, USD: 120, DKK: SUBSCRIPTION_PRICE_MONTHLY * 10 },
        perUser: false,
        minUsers: 1,
        maxUsers: 1,
        maxActiveClients: null,
      },
      {
        tier: "team",
        monthly: { EUR: 7, USD: 8, DKK: TEAM_SEAT_PRICE_MONTHLY },
        yearly: { EUR: 70, USD: 80, DKK: TEAM_SEAT_PRICE_MONTHLY * 10 },
        perUser: true,
        minUsers: TEAM_INCLUDED_SEATS,
        maxUsers: TEAM_MAX_SEATS,
        maxActiveClients: null,
      },
      {
        tier: "business",
        monthly: { EUR: 9, USD: 10, DKK: BUSINESS_SEAT_PRICE_MONTHLY },
        yearly: { EUR: 90, USD: 100, DKK: BUSINESS_SEAT_PRICE_MONTHLY * 10 },
        perUser: true,
        minUsers: BUSINESS_INCLUDED_SEATS,
        maxUsers: BUSINESS_MAX_SEATS,
        maxActiveClients: null,
      },
    ]);
  });

  it("de besluttede tal (8/11-2026) står i billing-koden", () => {
    // Fejler, hvis TimeTracks priser eller grænser ændres: så skal EUR/USD
    // i timewren-pricing.ts tages op samtidig.
    expect([
      PRIVAT_PRICE_MONTHLY,
      SUBSCRIPTION_PRICE_MONTHLY,
      TEAM_SEAT_PRICE_MONTHLY,
      BUSINESS_SEAT_PRICE_MONTHLY,
    ]).toEqual([29, 79, 49, 69]);
    expect([
      FREE_MAX_SEATS,
      FREE_MAX_ACTIVE_CLIENTS,
      PRIVAT_MAX_ACTIVE_CLIENTS,
    ]).toEqual([3, 3, 10]);
  });
});

describe("TimeWren Cloud-priser: prissiden", () => {
  it("en: kun EUR (Cloud faktureres i EUR med Stripe), ingen valutavælger", async () => {
    const html = await renderPricing("en");
    expect(html).not.toContain('name="currency"');
    expect(html).not.toMatch(/data-currency="(USD|DKK)"/);
    expect(planRow(html, "privat")).toBe(
      " Personal €4 per month 1 user Up to 10 active clients Manual time entries Tasks and Pomodoro timer Deduct time from prepaid hours Invoice tracked hours Start with Personal ",
    );
    expect(planRow(html, "solo")).toContain("€11 per month");
    expect(planRow(html, "solo")).toContain("Unlimited active clients");
    expect(planRow(html, "team")).toContain("€7 per user per month");
    expect(planRow(html, "team")).toContain("2 to 25 users");
    expect(planRow(html, "business")).toContain("€9 per user per month");
    expect(planRow(html, "business")).toContain("5 to 50 users");
    expect(planRow(html, "free")).toContain(
      "€0 per month Up to 3 users Up to 3 active clients Start and stop the timer Projects by client Client portal PDF and CSV export Start for free",
    );
    expect(html).toContain("All prices exclude VAT.");
    expect(html).not.toMatch(/billed in DKK|billed-dkk/);
    expect(html).toContain('href="https://timewren.com/register"');
    expect(html).not.toContain("Coming soon");
  });

  it("da: også EUR, med danske tal", async () => {
    const html = await renderPricing("da");
    expect(html).not.toContain('name="currency"');
    expect(planRow(html, "solo")).toMatch(/11\s€/);
    expect(planRow(html, "solo")).not.toContain("kr.");
    expect(planRow(html, "privat")).toContain("Op til 10 aktive kunder");
    expect(html).toContain("Alle priser er ekskl. moms.");
  });

  it.each(["de", "es"])("%s: kun EUR", async (l) => {
    const html = await renderPricing(l);
    expect(html).toContain('data-currency="EUR"');
    expect(html).not.toMatch(/data-currency="(USD|DKK)"/);
  });

  it("grænser og DKK-priser læses fra billing-koden, ikke fra siden", async () => {
    vi.resetModules();
    vi.doMock("@/lib/billing/plan-caps", async (orig) => ({
      ...(await orig<object>()),
      PRIVAT_MAX_ACTIVE_CLIENTS: 7,
      FREE_MAX_SEATS: 4,
    }));
    vi.doMock("@/lib/config", async (orig) => ({
      ...(await orig<object>()),
      SUBSCRIPTION_PRICE_MONTHLY: 81,
    }));
    const html = await renderPricing("en");
    expect(planRow(html, "privat")).toContain("Up to 7 active clients");
    expect(planRow(html, "free")).toContain("Up to 4 users");
    const { timewrenPlans: plans } = await import("../timewren-pricing");
    expect(plans().find((p) => p.tier === "solo")?.monthly.DKK).toBe(81);
  });

  it("valutavælgeren virker uden JS: CSS skjuler de andre valutaer", () => {
    const css = readFileSync(
      join(process.cwd(), "src/app/(timewren)/timewren-site/[locale]/site.css"),
      "utf8",
    ).replace(/\s+/g, " ");
    for (const c of ["EUR", "USD", "DKK"]) {
      expect(css).toContain(
        `.plan.cloud:has(#currency-${c}:checked) [data-currency]:not([data-currency="${c}"])`,
      );
    }
  });

  it("siden er statisk (ISR) og har ingen klientkomponenter", () => {
    const src = readFileSync(
      join(
        process.cwd(),
        "src/app/(timewren)/timewren-site/[locale]/pricing/page.tsx",
      ),
      "utf8",
    );
    expect(src).toMatch(/export const revalidate = \d+/);
    expect(src).not.toMatch(/"use client"|searchParams|cookies\(|headers\(/);
  });
});

const YEARLY_ENV = {
  STRIPE_TIMEWREN_PRIVAT_YEARLY_PRICE_ID: "price_privat_y",
  STRIPE_TIMEWREN_SOLO_YEARLY_PRICE_ID: "price_solo_y",
  STRIPE_TIMEWREN_TEAM_YEARLY_PRICE_ID: "price_team_y",
  STRIPE_TIMEWREN_BUSINESS_YEARLY_PRICE_ID: "price_business_y",
};

function planLinks(html: string, tier: string) {
  const m = html.match(new RegExp(`<li data-plan="${tier}">(.*?)</span></li>`));
  return [...(m?.[1] ?? "").matchAll(/<a href="([^"]+)"/g)].map((x) =>
    x[1].replace(/&amp;/g, "&"),
  );
}

function faqSchema(html: string) {
  const m = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/);
  return JSON.parse(m?.[1] ?? "null") as {
    "@type": string;
    mainEntity: { name: string; acceptedAnswer: { text: string } }[];
  } | null;
}

function visibleFaq(html: string) {
  return [...html.matchAll(/<summary>(.*?)<\/summary><p>(.*?)<\/p>/g)].map(
    (m) => [m[1], m[2]],
  );
}

describe("TimeWren-prissiden: knap pr. plan, prøve og FAQ (#1294)", () => {
  it("en knap pr. plan til /register?plan=<tier>; Gratis uden plan", async () => {
    const html = await renderPricing("en");
    expect(planLinks(html, "free")).toEqual(["https://timewren.com/register"]);
    for (const tier of ["privat", "solo", "team", "business"]) {
      expect(planLinks(html, tier)).toEqual([
        `https://timewren.com/register?plan=${tier}`,
      ]);
    }
    expect(planRow(html, "team")).toContain("Try Team free for 14 days");
  });

  it("prøveperioden står på siden, med dagene fra billing-koden", async () => {
    const html = await renderPricing("en");
    expect(html).toContain(
      "14 days free on Solo, Team and Business. Cancel any time.",
    );
    const da = await renderPricing("da");
    expect(da).toContain("14 dage gratis på Selvstændig, Team og Virksomhed.");
  });

  it("FAQ: hele selvbetjeningen fra prøve til sletning, også som FAQPage-JSON-LD", async () => {
    const html = await renderPricing("en");
    const visible = visibleFaq(html);
    expect(visible.map(([q]) => q)).toEqual([
      "Do I have to pay right away?",
      "What happens when the trial ends?",
      "How do I pay?",
      "Can the invoice show my company name, address and VAT number?",
      "Do the prices include VAT?",
      "Can I change plan or the number of users?",
      "How do I cancel?",
      "How do I get my data out?",
      "How do I delete my account or organisation?",
      "Can I move between self-hosted and Cloud?",
    ]);
    expect(visible[0][1]).toContain("start with 14 days free");
    expect(visible[1][1]).toContain("nothing is deleted");
    expect(visible[4][1]).toContain("VAT number");
    expect(visible[6][1]).toContain("Renew the plan");
    expect(visible[7][1]).toContain("Import and export");
    expect(visible[8][1]).toContain("Delete organisation");
    // Selvbetjening: ingen svar beder kunden skrive til os.
    for (const [, a] of visible) expect(a).not.toMatch(/contact us|email us/i);
    const schema = faqSchema(html);
    expect(schema?.["@type"]).toBe("FAQPage");
    // JSON-LD og den synlige FAQ er de samme spørgsmål og svar.
    expect(
      schema?.mainEntity.map((e) => [e.name, e.acceptedAnswer.text]),
    ).toEqual(visible.map(([q, a]) => [q, a.replace(/&#x27;/g, "'")]));
  });

  it.each(["da", "de", "es"])("%s: FAQ og JSON-LD på sproget", async (l) => {
    const html = await renderPricing(l);
    const schema = faqSchema(html);
    expect(schema?.mainEntity).toHaveLength(10);
    expect(schema?.mainEntity[0].acceptedAnswer.text).toContain("14");
    expect(schema?.mainEntity[0].name).not.toBe("Do I have to pay right away?");
  });
});

describe("TimeWren-prissiden: Cloud først (20/12-2026)", () => {
  it("Cloud-kortet og dets signup står før selvhosting; sammenligningen viser Cloud først", async () => {
    const html = await renderPricing("en");
    const cloud = html.indexOf('id="plan-cloud"');
    const self = html.indexOf('id="plan-self"');
    expect(cloud).toBeGreaterThan(-1);
    expect(self).toBeGreaterThan(cloud);
    // Header-CTA'en (alle sider) er Cloud-signup; GitHub-linket bliver.
    expect(html).toContain(
      '<a class="nav-cta" href="https://timewren.com/register" data-signup-location="header">Start free trial</a>',
    );
    expect(html).toContain('href="https://github.com/timewren/timewren"');
    expect(html).toMatch(
      /<a class="btn" href="https:\/\/timewren\.com\/register" data-signup-location="pricing_cloud">Start free trial<\/a>/,
    );
    const versus = html.slice(html.indexOf('id="versus-title"'));
    expect(versus).toContain("Cloud or self-hosted");
    expect(versus.indexOf(">TimeWren Cloud</th>")).toBeLessThan(
      versus.indexOf(">Self-hosted</th>"),
    );
    expect(versus).toMatch(
      /<th scope="row">Price<\/th><td>Free plan, or a paid plan from €4 a month<\/td><td>Free, forever<\/td>/,
    );
  });
});

describe("TimeWren-prissiden: årspriser (#1295)", () => {
  it("uden årspriserne i miljøet: ingen vælger, kun månedspriser", async () => {
    const html = await renderPricing("en");
    expect(html).not.toContain('name="interval"');
    expect(html).not.toContain("data-interval");
    expect(html).not.toContain("per year");
    expect(html).not.toContain("Can I pay yearly?");
  });

  it("mangler blot én årspris, er vælgeren væk", async () => {
    for (const [k, v] of Object.entries(YEARLY_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("STRIPE_TIMEWREN_TEAM_YEARLY_PRICE_ID", "");
    const html = await renderPricing("en");
    expect(html).not.toContain('name="interval"');
  });

  it("med årspriserne: måned/år-vælger, 10 x måned og år i signup-linket", async () => {
    for (const [k, v] of Object.entries(YEARLY_ENV)) vi.stubEnv(k, v);
    const html = await renderPricing("en");
    expect(html).toMatch(/id="interval-month"[^>]*checked/);
    expect(html).toContain('id="interval-year"');
    expect(html).toContain("2 months free");
    expect(planRow(html, "solo")).toContain("€11 €110");
    expect(planRow(html, "solo")).toContain("per month per year");
    expect(planRow(html, "team")).toContain("€7 €70");
    expect(planRow(html, "team")).toContain(
      "per user per month per user per year",
    );
    expect(planLinks(html, "solo")).toEqual([
      "https://timewren.com/register?plan=solo",
      "https://timewren.com/register?plan=solo&interval=year",
    ]);
    // Gratis har ingen interval: én knap, ikke to ens links.
    expect(planLinks(html, "free")).toEqual(["https://timewren.com/register"]);
    const yearlyQ = visibleFaq(html).find(([q]) => q === "Can I pay yearly?");
    expect(yearlyQ?.[1]).toContain("the same as 10 months");
    expect(faqSchema(html)?.mainEntity).toHaveLength(11);
  });

  // Unit-only CI images do not always include a browser.
  it.skipIf(!existsSync(chromium.executablePath()))(
    "viser kun det valgte beløb, enhed og tilmeldingslink uden JavaScript",
    async () => {
      for (const [k, v] of Object.entries(YEARLY_ENV)) vi.stubEnv(k, v);
      const css = readFileSync(
        join(
          process.cwd(),
          "src/app/(timewren)/timewren-site/[locale]/site.css",
        ),
        "utf8",
      );
      const comparisonCss = readFileSync(
        join(process.cwd(), "src/components/marketing/PlanComparison.css"),
        "utf8",
      );
      const html = await renderPricing("en");
      const browser = await chromium.launch({ chromiumSandbox: true });
      try {
        const page = await browser.newPage({
          javaScriptEnabled: false,
          viewport: { width: 1360, height: 1000 },
        });
        await page.route("**/*", (route) => route.abort());
        await page.setContent(
          `<!doctype html><style>${css}${comparisonCss}</style>${html}`,
        );
        const plan = page.locator('[data-plan="solo"]');
        for (const interval of ["month", "year", "month"]) {
          await page.locator(`label:has(#interval-${interval})`).click();
          const yearly = interval === "year";
          expect(
            await plan
              .locator(".amount [data-currency]:visible")
              .allTextContents(),
          ).toEqual([yearly ? "€110" : "€11"]);
          expect(
            await plan
              .locator(".unit [data-interval]:visible")
              .allTextContents(),
          ).toEqual([yearly ? "per year" : "per month"]);
          const link = plan.locator("a:visible");
          expect(await link.count()).toBe(1);
          expect(await link.getAttribute("href")).toBe(
            `https://timewren.com/register?plan=solo${yearly ? "&interval=year" : ""}`,
          );
        }
        const headers = page.locator("#compare thead th:visible");
        expect(await headers.count()).toBe(6);
        await page.setViewportSize({ width: 375, height: 800 });
        for (const tier of ["free", "privat", "team", "business", "solo"]) {
          await page
            .locator(`#compare label:has(input[value="${tier}"])`)
            .click();
          expect(await headers.count()).toBe(2);
          expect(await headers.last().getAttribute("data-tier")).toBe(tier);
          const width = await headers
            .last()
            .evaluate((el) => el.getBoundingClientRect().width);
          expect(width).toBeGreaterThan(110);
        }
      } finally {
        await browser.close();
      }
    },
    20000,
  );
});
