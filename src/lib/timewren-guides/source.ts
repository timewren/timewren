import { defineI18n } from "fumadocs-core/i18n";
import { loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import {
  GUIDES_DEFAULT_LOCALE,
  GUIDES_LOCALES,
} from "@/lib/brands/timewren-guides";

/*
 * Fumadocs-kilden til TimeWren-guides (HTML-siderne). Filerne ligger i
 * content/guides/<sprog>/<slug>.mdx (parser "dir"). Som i docs er defineDocs
 * en makro, der kompileres ved build, så kilden kun kan importeres fra
 * Next-ruter, ikke fra Vitest. Metadata, feed og sitemap læser filerne
 * direkte i content.ts.
 */

export const guidesI18n = defineI18n({
  languages: [...GUIDES_LOCALES],
  defaultLanguage: GUIDES_DEFAULT_LOCALE,
  hideLocale: "default-locale",
  parser: "dir",
});

const guides = defineDocs({
  dir: "content/guides",
  docs: { schema: pageSchema },
  meta: { schema: metaSchema },
});

export const guidesSource = loader({
  baseUrl: "/guides",
  source: guides.toFumadocsSource(),
  i18n: guidesI18n,
});
