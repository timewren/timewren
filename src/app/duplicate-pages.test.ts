import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import sitemap from "./sitemap";

const MOVED = [
  ["/konsulent-timeregistrering", "/timeregistrering-konsulent"],
  ["/dinero-timeregistrering", "/dinero"],
  ["/timetracking", "/time-tracking"],
  ["/time-tracking-app", "/time-tracking"],
] as const;

describe("sammenlagte dubletsider", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(MOVED)("%s viderestilles permanent til %s", async (from, to) => {
    const redirects = (await nextConfig.redirects?.()) ?? [];
    expect(redirects).toContainEqual({
      source: from,
      destination: to,
      permanent: true,
    });
    expect(redirects.map((r) => r.source)).not.toContain(to);
    const page = (p: string) => join(__dirname, `(marketing)${p}/page.tsx`);
    expect(existsSync(page(from))).toBe(false);
    expect(existsSync(page(to))).toBe(true);
  });

  it("de gamle adresser står hverken i sitemap, HTML-sitemap eller llms.txt", () => {
    const urls = sitemap().map((e) => new URL(e.url).pathname);
    const lists = [
      "(marketing)/sitemap-html/page.tsx",
      "llms.txt/route.ts",
    ].map((f) => readFileSync(join(__dirname, f), "utf8"));
    for (const [from] of MOVED) {
      expect(urls).not.toContain(from);
      for (const source of lists) expect(source).not.toMatch(`${from}\\b(?!-)`);
    }
  });
});
