import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DPA_MARKDOWN } from "@/lib/enterprise/dpa/content";
import { SUB_PROCESSORS, subProcessors } from "./sub-processors";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));

const pages = {
  "/privacy": (await import("@/app/(marketing)/privacy/page")).default,
  "/gdpr": (await import("@/app/(marketing)/gdpr/page")).default,
  "/tillid": (await import("@/app/(marketing)/tillid/page")).default,
};

const decode = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

describe("listen over databehandlere", () => {
  it.each(Object.entries(pages))("%s viser alle på listen", (_path, Page) => {
    const text = decode(renderToStaticMarkup(<Page />));
    for (const p of [...subProcessors("core"), ...subProcessors("optional")]) {
      expect(text).toContain(p.name);
      expect(text).toContain(p.purpose);
    }
  });

  // Kendte forskelle, til næste version af aftalen er varslet
  const MISSING_IN_DPA = [
    "fejlspor",
    "revenuecat",
    "appStore",
    "googlePlay",
    "messagebird",
  ];
  const ONLY_IN_DPA = ["Functional Software, Inc. / Sentry (USA)"];

  const annex = DPA_MARKDOWN.slice(DPA_MARKDOWN.indexOf("## Bilag C"));
  const rows = annex
    .split("\n")
    .filter((line) => /^\| (?!-|Underdatabehandler|Tjeneste)/.test(line))
    .map((line) => line.split("|")[1].trim());

  it("svarer til bilag C, bortset fra de kendte forskelle", () => {
    const listed = SUB_PROCESSORS.flatMap(({ dpa }) =>
      dpa && dpa !== "own" ? [dpa as string] : [],
    );
    expect(rows.length).toBeGreaterThan(5);
    for (const name of listed) {
      expect(rows.some((row) => row.startsWith(name))).toBe(true);
    }
    expect(
      rows.filter((row) => !listed.some((name) => row.startsWith(name))),
    ).toEqual(ONLY_IN_DPA);
    expect(
      SUB_PROCESSORS.filter((p) => p.dpa === null).map((p) => p.id),
    ).toEqual(MISSING_IN_DPA);
  });
});
