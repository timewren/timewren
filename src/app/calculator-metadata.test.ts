import type { Metadata } from "next";
import { afterEach, expect, it, vi } from "vitest";
import { metadata as days } from "./(marketing)/arbejdsdage-2027/page";
import { metadata as shifts } from "./(marketing)/arbejdstimer-beregner/page";
import { metadata as monthly } from "./(marketing)/arbejdstimer-pr-maaned/page";
import { metadata as template } from "./(marketing)/blog/klippekort-skabelon/page";
import { metadata as minutes } from "./(marketing)/minutter-til-timer/page";
import { metadata as wages } from "./(marketing)/timeloen-beregner/page";
import { metadata as rates } from "./(marketing)/timepris-beregner/page";
import robots from "./robots";
import sitemap from "./sitemap";

const pages: [string, Metadata, string][] = [
  ["timepris-beregner", rates, "450 kr."],
  ["arbejdstimer-pr-maaned", monthly, "160,33 timer"],
  ["arbejdsdage-2027", days, "6 helligdage"],
  ["timeloen-beregner", wages, "218,30 kr. i timen"],
  ["arbejdstimer-beregner", shifts, "7,5 timer"],
  ["minutter-til-timer", minutes, "15 minutter = 0,25 timer"],
];

const origin = "https://timetrack.dk";

function shareImage(meta: Metadata) {
  const [image] = [meta.openGraph?.images].flat();
  if (!image) throw new Error("Missing share image");
  const source =
    typeof image === "object" && "url" in image ? image.url : image;
  const url = new URL(source, origin);
  expect(url.origin).toBe(origin);
  expect(url.pathname).not.toBe("/");
  return url;
}

it.each(pages)(
  "%s answers the query in the search snippet",
  (slug, meta, answer) => {
    const title =
      typeof meta.title === "string"
        ? `${meta.title} | TimeTrack`
        : meta.title && "absolute" in meta.title
          ? meta.title.absolute
          : undefined;
    expect(title?.length).toBeLessThanOrEqual(60);
    expect(meta.description).toContain(answer);
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", origin);
    const image = shareImage(meta);
    const path = image.pathname + image.search;
    for (const rule of [robots().rules].flat()) {
      // The marketing rules use literal prefixes. The longest match wins.
      const longest = (paths: string | string[] = []) =>
        Math.max(
          -1,
          ...[paths]
            .flat()
            .filter((p) => path.startsWith(p))
            .map((p) => p.length),
        );
      expect(longest(rule.allow), path).toBeGreaterThanOrEqual(
        longest(rule.disallow),
      );
    }
    expect(meta.description?.length).toBeLessThanOrEqual(155);
    expect(meta.alternates?.canonical).toBe(`/${slug}`);
  },
);

afterEach(() => vi.unstubAllEnvs());

it("lists each calculator and the klippekort article once at its canonical URL", () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
  const urls = sitemap().map(({ url }) => url);
  expect(template.alternates?.canonical).toBe("/blog/klippekort-skabelon");
  for (const meta of [...pages.map(([, meta]) => meta), template]) {
    const canonical = `https://timetrack.dk${meta.alternates?.canonical}`;
    expect(urls.filter((url) => url === canonical)).toHaveLength(1);
  }
});

it.each([
  ["minutter-til-timer", minutes, "100-dele"],
  ["timeloen-beregner", wages, "månedsløn"],
  ["arbejdstimer-beregner", shifts, "nattevagter"],
] as const)("%s offers a tool and a matching share image", (_, meta, term) => {
  expect(meta.title).toMatch(/beregn|omregn/i);
  expect(meta.title).toContain(term);
  expect(meta.openGraph?.title).toBe(meta.title);
  const image = shareImage(meta);
  expect(image.pathname).toBe("/api/og");
  expect(image.searchParams.get("title")).toContain(term);
  expect(image.searchParams.get("badge")).toBe("Gratis beregner");
});
