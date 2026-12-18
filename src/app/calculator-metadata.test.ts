import type { Metadata } from "next";
import { afterEach, expect, it, vi } from "vitest";
import { metadata as days } from "./(marketing)/arbejdsdage-2027/page";
import { metadata as shifts } from "./(marketing)/arbejdstimer-beregner/page";
import { metadata as monthly } from "./(marketing)/arbejdstimer-pr-maaned/page";
import { metadata as template } from "./(marketing)/blog/klippekort-skabelon/page";
import { metadata as minutes } from "./(marketing)/minutter-til-timer/page";
import { metadata as wages } from "./(marketing)/timeloen-beregner/page";
import { metadata as rates } from "./(marketing)/timepris-beregner/page";
import sitemap from "./sitemap";

const pages: [string, Metadata, string][] = [
  ["timepris-beregner", rates, "450 kr."],
  ["arbejdstimer-pr-maaned", monthly, "160,33 timer"],
  ["arbejdsdage-2027", days, "6 helligdage"],
  ["timeloen-beregner", wages, "218,30 kr. i timen"],
  ["arbejdstimer-beregner", shifts, "7,5 timer"],
  ["minutter-til-timer", minutes, "15 minutter = 0,25 timer"],
];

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
