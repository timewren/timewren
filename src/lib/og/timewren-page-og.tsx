import { ImageResponse } from "next/og";
import type { Locale } from "@/lib/brands/registry";
import { OG_KEYS, type OgKey } from "@/lib/brands/timewren-site";
import { getSiteMessages, siteMetaCopy } from "@/lib/brands/timewren-site-copy";
import { OG_SIZE, ogFonts } from "@/lib/og/brand-og";

/**
 * Delingsbillede pr. TimeWren-side og sprog: /og/<sprog>/<nøgle>.png
 * (src/lib/brands/timewren-site.ts → ogImagePath). Titel og beskrivelse er
 * de samme tekster som i <title> og meta description, så billedet altid
 * passer til siden. Farverne er brandkittets (site.css): mørk skov med
 * mos-bånd og kobberet fra klippekortets huller.
 */

export function isOgKey(k: string): k is OgKey {
  return (OG_KEYS as readonly string[]).includes(k);
}

const C = {
  bg: "#1C2119",
  moss: "#3F5A3A",
  text: "#E8EDE3",
  muted: "#B8C2B0",
  copper: "#C58B4E",
};

/** "Pricing | TimeWren" → "Pricing". */
function stripBrand(title: string): string {
  return title.replace(/\s*\|\s*TimeWren.*$/, "");
}

export function ogCopy(locale: Locale, key: OgKey) {
  const m = getSiteMessages(locale);
  if (key === "docs") {
    return { title: "TimeWren Docs", subtitle: m.meta.selfHosting.description };
  }
  if (key === "home") {
    // The description opens with the headline sentence; the image already has it as the title.
    return {
      title: m.home.title,
      subtitle: m.meta.home.description.replace(/^[^.]*\.\s*/, ""),
    };
  }
  const meta = siteMetaCopy(locale, key);
  return { title: stripBrand(meta.title), subtitle: meta.description };
}

export function timewrenPageOg(locale: Locale, key: OgKey) {
  const { title, subtitle } = ogCopy(locale, key);
  const big = key === "home";
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: C.bg,
        color: C.text,
        padding: "64px 72px",
        fontFamily: "Schibsted Grotesk",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <div
          style={{
            display: "flex",
            width: 44,
            height: 44,
            borderRadius: 11,
            background: C.moss,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: 18,
              height: 18,
              borderRadius: 9,
              background: C.copper,
            }}
          />
        </div>
        <div
          style={{ fontSize: 36, fontWeight: 700, letterSpacing: "-0.02em" }}
        >
          TimeWren
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div
          style={{
            fontSize: big ? 68 : 72,
            fontWeight: 700,
            lineHeight: 1.05,
            letterSpacing: "-0.03em",
            maxWidth: 1000,
          }}
        >
          {title}
        </div>
        <div
          style={{
            fontSize: 30,
            lineHeight: 1.35,
            color: C.muted,
            maxWidth: 980,
          }}
        >
          {subtitle}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 26,
          color: C.muted,
        }}
      >
        <div>timewren.com</div>
        <div>AGPL-3.0</div>
      </div>
    </div>,
    { ...OG_SIZE, fonts: ogFonts() },
  );
}
