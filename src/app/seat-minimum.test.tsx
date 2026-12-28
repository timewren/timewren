import { readdirSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement, ReactNode } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { softwareApplicationJsonLd } from "@/lib/brands/timewren-jsonld";
import {
  formatPrice,
  PRICE_CURRENCIES,
  timewrenPlans,
} from "@/lib/brands/timewren-pricing";
import { SITE_LOCALES } from "@/lib/brands/timewren-site";
import { siteTranslator } from "@/lib/brands/timewren-site-copy";
import {
  BUSINESS_SEAT_PRICE_MONTHLY,
  includedSeatsForTier,
  seatPriceForTier,
  TEAM_SEAT_PRICE_MONTHLY,
} from "@/lib/config";
import { listGuides } from "@/lib/timewren-guides/content";

// Siderne gengives med deres rigtige ramme, så alt det, en side sender med
// (titel, badge, relaterede links, CTA), tjekkes. Kun navigation og footer,
// som er ens på alle sider, er udeladt.
vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("@/components/marketing/PlanComparison.css", () => ({}));
vi.mock(
  "@/app/(timewren)/timewren-site/[locale]/[...path]/landing.css",
  () => ({}),
);
vi.mock(
  "@/app/(timewren)/timewren-site/[locale]/calculators/calculators.css",
  () => ({}),
);
vi.mock(
  "@/app/(timewren)/timewren-site/guides/[locale]/guides.css",
  () => ({}),
);
// Fumadocs-kilderne kompileres kun af Next. Her er brødteksten den rå MDX fra
// de samme filer; resten af siden gengives som normalt.
vi.mock("@/lib/timewren-docs/source", async () => {
  const { getDocPage, getDocPages } = await import(
    "@/lib/timewren-docs/content"
  );
  type Page = NonNullable<ReturnType<typeof getDocPage>>;
  const page = (p: Page | null) =>
    p && { slugs: p.slugs, data: { ...p, toc: [], body: () => p.body } };
  return {
    docsSource: {
      getPage: (slugs: string[], locale: Page["locale"]) =>
        page(getDocPage(locale, slugs)),
      getPages: (locale: Page["locale"]) => getDocPages(locale).map(page),
    },
  };
});
vi.mock("@/lib/timewren-guides/source", async () => {
  const { getGuide } = await import("@/lib/timewren-guides/content");
  return {
    guidesSource: {
      getPage: ([slug]: string[], locale: (typeof SITE_LOCALES)[number]) => {
        const guide = getGuide(locale, slug);
        return guide && { data: { toc: [], body: () => guide.body } };
      },
    },
  };
});
// Docs-rammen kræver Fumadocs' layout; dens indhold gives videre uændret.
vi.mock("fumadocs-ui/layouts/docs/page", () => {
  const pass = ({ children }: { children?: ReactNode }) => children;
  return {
    DocsPage: pass,
    DocsTitle: pass,
    DocsDescription: pass,
    DocsBody: pass,
  };
});
// Udgivelserne hentes fra GitHub. Siderne vises også, når de ikke kan hentes.
vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
vi.mock("next/font/google", () => ({
  Bricolage_Grotesque: () => ({ variable: "display" }),
}));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { loadMessages } = await import("@/i18n/messages/load");
  return {
    getLocale: async () => "da",
    getTranslations: async (
      opts: string | { locale: string; namespace: string },
    ) =>
      createTranslator({
        locale: "da",
        messages: await loadMessages("da"),
        namespace: typeof opts === "string" ? opts : opts.namespace,
      } as never),
  };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "timetrack.dk" }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

type Params = Record<string, string | string[]>;
interface PageProps {
  params: Promise<Params>;
  searchParams: Promise<Params>;
}
interface PageModule {
  default: (props: PageProps) => ReactElement | Promise<ReactElement>;
  metadata?: object;
  generateMetadata?: (props: PageProps) => Promise<object>;
  generateStaticParams?: () => Params[] | Promise<Params[]>;
}

const MARKETING = join(process.cwd(), "src/app/(marketing)");
const TIMEWREN = join(process.cwd(), "src/app/(timewren)/timewren-site");

/** Alle ruter i mappen, fundet på disken. [...notFound] er 404-siden. */
function routesIn(dir: string) {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /(^|\/)page\.tsx$/.test(file))
    .map((file) => file.replace(/\/?page\.tsx$/, ""))
    .filter((route) => route !== "[...notFound]")
    .sort();
}

/** Tekst og strukturerede data, uden tags. */
async function text(element: ReactElement) {
  const { prelude } = await prerender(
    <NextIntlClientProvider locale="da" messages={await loadMessages("da")}>
      {element}
    </NextIntlClientProvider>,
  );
  return (await new Response(prelude).text())
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

/** Metadata og indhold for hver udgave af ruten. */
async function renderRoute(dir: string, route: string, base: Params = {}) {
  const mod: PageModule = await import(
    /* @vite-ignore */ join(dir, route, "page.tsx")
  );
  const variants = ((await mod.generateStaticParams?.()) ?? [{}]).filter(
    (v) => !base.locale || !v.locale || v.locale === base.locale,
  );
  const parts: string[] = [];
  for (const variant of variants) {
    const props: PageProps = {
      params: Promise.resolve({ ...base, ...variant }),
      searchParams: Promise.resolve({}),
    };
    const meta = mod.metadata ?? (await mod.generateMetadata?.(props));
    // Metadata og side hver for sig, så en pris sidst i metadata ikke låner
    // et minimum fra siden.
    parts.push(
      JSON.stringify(meta ?? {}),
      await text(await mod.default(props)),
    );
  }
  return parts;
}

const SEAT_PLANS = [
  {
    price: TEAM_SEAT_PRICE_MONTHLY,
    yearly: seatPriceForTier("team", "yearly"),
    seats: includedSeatsForTier("team"),
  },
  {
    price: BUSINESS_SEAT_PRICE_MONTHLY,
    yearly: seatPriceForTier("business", "yearly"),
    seats: includedSeatsForTier("business"),
  },
];

/** Samme tal, men ikke vores pris på en plads. */
const NOT_OUR_SEAT_PRICE = [
  // En konkurrents pris (blog/tidsregistrering-medarbejdere-systemer).
  "59 eller 69 kr. pr. medarbejder/md.",
  // Beregnerens resultat for det antal, man selv har valgt. Er det under
  // minimum, skriver beregneren det (TeamPrisBeregner.test.tsx).
  /Pr\. bruger \d+ kr\. \/md Pladser \d+/g,
  // Beregnerens total med moms: 8 brugere på Team er tilfældigvis også 490 kr.
  /ekskl\. moms · [\d.]+ kr\. inkl\. moms/g,
];

/**
 * Hvert sted, prisen for en plads på Team eller Virksomhed står, uden at det
 * mindste antal brugere følger lige efter. Reglen kigger på beløbet (pr. måned
 * eller år, i kr., kroner eller DKK) og ikke på "pr. bruger", så teksten
 * omkring beløbet kan formuleres frit. Også skrevet samlet:
 * "49 eller 69 kr. pr. bruger (mindst 2 eller 5 brugere)".
 */
function withoutMinimum(content: string) {
  const own = NOT_OUR_SEAT_PRICE.reduce<string>(
    (rest, other) => rest.replaceAll(other, " "),
    content,
  );
  return SEAT_PLANS.flatMap(({ price, yearly, seats }) =>
    [
      ...own.matchAll(
        new RegExp(
          `\\b(${price}|${yearly})( (eller|og) \\d+)? ?(kr|kroner|DKK)\\b`,
          "g",
        ),
      ),
    ]
      .map((m) => own.slice(m.index, m.index + 75))
      .filter(
        (after) =>
          !new RegExp(
            `[ (](mindst|min\\.|minimum).*\\b${seats}( eller \\d+)? (brugere|users)`,
          ).test(after),
      ),
  );
}

describe("mindste antal brugere ved priser pr. bruger", () => {
  const [{ price, yearly, seats }] = SEAT_PLANS;

  it.each([
    `Team koster ${price} kr. pr. bruger/md. ekskl. moms.`,
    `Team ${price} kr./md.`,
    `Team koster ${price} kroner pr. bruger om måneden.`,
    `Team koster ${yearly} kr. pr. bruger/år.`,
    `Team ${price} kr. pr. bruger/md. (mindst ${seats + 1} brugere)`,
  ])("reglen fanger: %s", (sentence) => {
    expect(withoutMinimum(sentence)).toHaveLength(1);
  });

  it("reglen godtager prisen med det rigtige minimum", () => {
    expect(
      withoutMinimum(
        `Team ${price} kr. pr. bruger/md. ekskl. moms, mindst ${seats} brugere.`,
      ),
    ).toEqual([]);
  });

  it.each(routesIn(MARKETING))("timetrack.dk/%s", async (route) => {
    const parts = await renderRoute(MARKETING, route);
    expect(parts.flatMap(withoutMinimum)).toEqual([]);
  });

  it("llms.txt og prissiden som markdown", async () => {
    const llms = await (await import("./llms.txt/route")).GET().text();
    const { GET } = await import("./api/markdown/[...path]/route");
    const markdown = await (
      await GET(new NextRequest("https://timetrack.dk/api/markdown/pricing"), {
        params: Promise.resolve({ path: ["pricing"] }),
      })
    ).text();
    for (const content of [llms, markdown]) {
      expect(content).toMatch(new RegExp(`\\b${price} (kr|DKK)`));
      expect(withoutMinimum(content.replace(/\s+/g, " "))).toEqual([]);
    }
  });
});

const CURRENCY_WORDS = {
  EUR: "€|EUR\\b|euros?\\b",
  USD: "\\$|USD\\b|dollars?\\b",
  DKK: "kr\\b|DKK\\b|kroner\\b",
};
const PER_USER =
  /\b(per|pr\.|pro|je|por|\/) ?(user|seat|person|bruger|plads|Nutzer|Benutzer|usuario|persona)/i;
const USERS = "(users|people|brugere|Nutzer|Benutzer|usuarios)";
const AT_LEAST =
  "(min\\.|minimum|at least|mindst|mindestens|mínimo|al menos)( de)?";

/**
 * Samme regel for TimeWren på alle sitets sprog: beløbet for en plads på Team
 * eller Virksomhed i en af de viste valutaer, uden det mindste antal brugere
 * lige efter. Årsprisen (fx 90 €) ligner også en timepris i guiderne, så den
 * tæller kun, når der står "pr. bruger" ved den.
 */
function timewrenWithoutMinimum(content: string) {
  const plain = content.replace(/\s+/g, " ");
  return timewrenPlans()
    .filter((plan) => plan.perUser)
    .flatMap((plan) => {
      const minimum = new RegExp(
        `\\b${plan.minUsers} (to|til|bis|a) ${plan.maxUsers} ${USERS}|${AT_LEAST} ${plan.minUsers} ${USERS}`,
        "i",
      );
      return PRICE_CURRENCIES.flatMap((currency) =>
        [plan.monthly[currency], plan.yearly[currency]].flatMap((amount, i) => {
          const words = CURRENCY_WORDS[currency];
          return [
            ...plain.matchAll(
              new RegExp(
                `(${words}) ?${amount}(?![\\d]|[.,]\\d)|(?<![\\d.,])${amount}[ -]?(${words})`,
                "gi",
              ),
            ),
          ]
            .map((m) => plain.slice(m.index, m.index + 110))
            .filter((after) => i === 0 || PER_USER.test(after))
            .filter((after) => !minimum.test(after));
        }),
      );
    });
}

describe("TimeWren Cloud", () => {
  const seatPlans = timewrenPlans().filter((plan) => plan.perUser);
  const [team] = seatPlans;

  it.each([
    `Team costs €${team.monthly.EUR} per user.`,
    `Team koster ${team.monthly.EUR} € pr. bruger.`,
    `Team kostet ${team.monthly.EUR}\u00a0€ pro Nutzer.`,
    `Team cuesta ${team.monthly.EUR} euros por usuario.`,
    `Team is EUR ${team.monthly.EUR} a month.`,
    `Team costs €${team.yearly.EUR} per user per year.`,
    `Team costs €${team.monthly.EUR} per user, at least ${team.minUsers + 1} users.`,
  ])("reglen fanger: %s", (sentence) => {
    expect(timewrenWithoutMinimum(sentence)).toHaveLength(1);
  });

  it.each(SITE_LOCALES)("reglen godtager pris med minimum: %s", (locale) => {
    const t = siteTranslator(locale);
    const price = formatPrice(locale, "EUR", team.monthly.EUR);
    const range = t("pricing.users.range", {
      min: team.minUsers,
      max: team.maxUsers,
    });
    expect(
      timewrenWithoutMinimum(
        `Team ${price} ${t("pricing.perUserMonth")}, ${range}.`,
      ),
    ).toEqual([]);
  });

  it.each(
    SITE_LOCALES.flatMap((locale) =>
      routesIn(TIMEWREN)
        // Oversigten over guides findes kun på sprog med artikler.
        .filter((r) => r !== "guides/[locale]" || listGuides(locale).length > 0)
        .map((route) => [locale, route] as const),
    ),
  )("%s/%s", async (locale, route) => {
    const parts = await renderRoute(TIMEWREN, route, { locale });
    expect(parts.flatMap(timewrenWithoutMinimum)).toEqual([]);
    if (route === "[locale]/pricing")
      expect(parts.join(" ")).toContain(
        siteTranslator(locale)("pricing.perUserMonth"),
      );
  });

  it("llms.txt og llms-full.txt", async () => {
    const { llmsFull, llmsIndex } = await import("@/lib/timewren-docs/content");
    for (const content of [llmsIndex(""), llmsFull("")])
      expect(timewrenWithoutMinimum(content)).toEqual([]);
  });

  it("strukturerede data: tilbuddet er det mindste køb, ikke én plads", () => {
    const { offers } = softwareApplicationJsonLd("en");
    for (const plan of seatPlans) {
      const total = String(plan.monthly.EUR * plan.minUsers);
      expect(offers).toContainEqual(
        expect.objectContaining({
          price: total,
          eligibleQuantity: expect.objectContaining({
            minValue: plan.minUsers,
          }),
          priceSpecification: expect.objectContaining({
            price: String(plan.monthly.EUR),
            referenceQuantity: expect.objectContaining({ value: 1 }),
            eligibleQuantity: expect.objectContaining({
              minValue: plan.minUsers,
            }),
          }),
        }),
      );
    }
  });
});
