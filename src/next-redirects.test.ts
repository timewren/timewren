import { existsSync, readFileSync } from "node:fs";
// Next's testing helper needs the AsyncLocalStorage global that the server sets up.
import "next/dist/server/node-environment-baseline";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import { getBrandConfigs } from "./lib/brands/registry";
import { BLOG_POSTS } from "./lib/marketing/blog-posts";

const SLUGS = BLOG_POSTS.map((p) => p.slug);
const pageUrl = (slug: string) =>
  new URL(`./app/(marketing)/blog/${slug}/page.tsx`, import.meta.url);

const MOVED = [
  ["/priser", "/pricing"],
  ["/funktioner", "/features"],
  ["/blog/desktop-app-coming-soon", "/blog/desktop-app"],
] as const;

const timewren = getBrandConfigs("").timewren;
const TIMEWREN_HOSTS = [...timewren.hosts, ...timewren.aliasHosts];

const respond = (url: string) =>
  unstable_getResponseFromNextConfig({
    url,
    nextConfig,
    headers: { host: new URL(url).host },
  });

/** Regressionsvagt for #1311: adresser, der gav 404 eller er flyttet. */
describe("redirects (#1311)", () => {
  it.each(MOVED)(
    "sender timetrack.dk%s permanent til %s",
    async (source, destination) => {
      for (const host of ["timetrack.dk", "www.timetrack.dk"]) {
        const response = await respond(`https://${host}${source}`);
        expect(response.status).toBe(308);
        expect(response.headers.get("location")).toBe(
          `https://${host}${destination}`,
        );
      }
    },
  );

  it.each(MOVED)("rører ikke %s på TimeWren-domænerne", async (source) => {
    for (const host of TIMEWREN_HOSTS) {
      const response = await respond(`https://${host}${source}`);
      expect(response.headers.get("location"), host).toBeNull();
    }
  });

  // Et omdøbt slug, der hænger ved i en side (canonical, JSON-LD, slug-prop),
  // giver 404 eller en fejl ved rendering.
  it.each(SLUGS)("siden %s findes og henviser kun til kendte slugs", (slug) => {
    expect(existsSync(pageUrl(slug))).toBe(true);
    const source = readFileSync(pageUrl(slug), "utf8");
    const referenced = [
      ...source.matchAll(/(?:\/blog\/|\bslug=")([a-z0-9-]+)/g),
    ].map((match) => match[1]);
    expect(referenced.filter((s) => !SLUGS.includes(s))).toEqual([]);
  });
});
