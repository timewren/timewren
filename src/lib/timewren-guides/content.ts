import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Locale } from "@/lib/brands/registry";
import {
  GUIDES_LOCALES,
  isGuideSlug,
  localizedGuideSlug,
} from "@/lib/brands/timewren-guides";
import { parseFrontmatter } from "@/lib/timewren-docs/content";
import type { GuideSitemapEntry } from "./seo";

/*
 * TimeWren-guides som MDX, læst direkte fra content/guides/<sprog>/<slug>.mdx.
 * HTML-siderne renderes af Fumadocs' MDX-compiler (source.ts) fra de samme
 * filer; metadata, feed, sitemap og JSON-LD læser dem her, så de kan testes
 * uden Next.
 *
 * Frontmatter (`key: "værdi"`): title, description, date og updated
 * (ÅÅÅÅ-MM-DD), related (kommaseparerede slugs). Slutter artiklen med en
 * H2 "FAQ" (de: "Häufige Fragen"), er hver H3 under den et spørgsmål og
 * teksten under det svaret (bliver til FAQPage-JSON-LD).
 */

export const GUIDES_CONTENT_DIR = path.join(process.cwd(), "content", "guides");

export interface FaqItem {
  question: string;
  answer: string;
}

export interface Guide {
  locale: Locale;
  slug: string;
  title: string;
  description: string;
  /** Udgivet, ÅÅÅÅ-MM-DD. */
  date: string;
  /** Sidst rettet, ÅÅÅÅ-MM-DD (mindst date). */
  updated: string;
  related: string[];
  /** Rå MDX efter frontmatter. */
  body: string;
  readingMinutes: number;
  faq: FaqItem[];
}

const WORDS_PER_MINUTE = 200;

function fileFor(locale: Locale, slug: string): string {
  return path.join(GUIDES_CONTENT_DIR, locale, `${slug}.mdx`);
}

/** Markdown → ren tekst (til svar i JSON-LD og ordtælling). */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*(?:[-*]|\d+\.)\s+/gm, "")
    .replace(/^\|?[\s:|-]+\|?$/gm, " ")
    .replace(/(\*\*|__|\*|_)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/[>#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(md: string): number {
  const t = plainText(md);
  return t ? t.split(" ").length : 0;
}

/** Spørgsmål og svar under den afsluttende FAQ-overskrift. */
export function extractFaq(body: string): FaqItem[] {
  const m = body.match(
    /^##\s+(?:FAQ|Häufige Fragen|Preguntas frecuentes|Ofte stillede spørgsmål)[^\n]*\n([\s\S]*)$/im,
  );
  if (!m) return [];
  const items: FaqItem[] = [];
  const chunks = m[1].split(/^###\s+/m).slice(1);
  for (const chunk of chunks) {
    const nl = chunk.indexOf("\n");
    const question = plainText(nl === -1 ? chunk : chunk.slice(0, nl));
    const answer = plainText(nl === -1 ? "" : chunk.slice(nl + 1));
    if (question && answer) items.push({ question, answer });
  }
  return items;
}

export function getGuide(locale: Locale, slug: string): Guide | null {
  if (!isGuideSlug(slug)) return null;
  const file = fileFor(locale, slug);
  if (!existsSync(file)) return null;
  const { data, body } = parseFrontmatter(readFileSync(file, "utf8"));
  const date = data.date ?? "";
  return {
    locale,
    slug,
    title: data.title ?? slug,
    description: data.description ?? "",
    date,
    updated: data.updated || date,
    related: (data.related ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    body,
    readingMinutes: Math.max(1, Math.round(wordCount(body) / WORDS_PER_MINUTE)),
    faq: extractFaq(body),
  };
}

/** Alle artikler på et sprog, nyeste først. */
export function listGuides(locale: Locale): Guide[] {
  const dir = path.join(GUIDES_CONTENT_DIR, locale);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".mdx"))
    .map((f) => getGuide(locale, f.slice(0, -".mdx".length)))
    .filter((g): g is Guide => g !== null)
    .sort(
      (a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug),
    );
}

/** Sprog, der har mindst én artikel. */
export function guideLocales(): Locale[] {
  return GUIDES_LOCALES.filter((l) => listGuides(l).length > 0);
}

/** Sprog, en artikel findes på. */
export function guideTranslations(slug: string): Locale[] {
  return GUIDES_LOCALES.filter((l) =>
    existsSync(fileFor(l, localizedGuideSlug(l, slug))),
  );
}

/** Relaterede artikler: de angivne i frontmatter (på sproget), ellers de nyeste andre. */
export function relatedGuides(guide: Guide, limit = 3): Guide[] {
  const picked = guide.related
    .map((s) => getGuide(guide.locale, s))
    .filter((g): g is Guide => g !== null && g.slug !== guide.slug);
  if (picked.length >= limit) return picked.slice(0, limit);
  const rest = listGuides(guide.locale).filter(
    (g) => g.slug !== guide.slug && !picked.some((p) => p.slug === g.slug),
  );
  return [...picked, ...rest].slice(0, limit);
}

/** Til sitemap'en: oversigten og hver artikel med lastmod pr. sprog. */
export function guidesSitemapEntries(): GuideSitemapEntry[] {
  const bySlug = new Map<string, GuideSitemapEntry>();
  const overview: GuideSitemapEntry = { slug: null, lastmod: {} };
  for (const locale of GUIDES_LOCALES) {
    for (const g of listGuides(locale)) {
      const slug = localizedGuideSlug("en", g.slug);
      let e = bySlug.get(slug);
      if (!e) {
        e = { slug, lastmod: {} };
        bySlug.set(slug, e);
      }
      e.lastmod[locale] = g.updated;
      if (g.updated > (overview.lastmod[locale] ?? "")) {
        overview.lastmod[locale] = g.updated;
      }
    }
  }
  return [overview, ...bySlug.values()];
}
