import { createTranslator } from "next-intl";
import type { ReactNode } from "react";
import { brandize } from "./brandize";
import { catalogMessages } from "./catalog-messages";
import legalPages from "./catalogs/legalPages";
import { isLocale, type Locale } from "./config";

type RichTag = (chunks: ReactNode) => ReactNode;

/** Oversætteren for `legalPages`: tekst og tekst med tags (fx `<link>`). */
export type LegalPagesT = ((key: string) => string) & {
  rich: (key: string, tags: Record<string, RichTag>) => ReactNode;
};

/**
 * Oversætter til TimeTracks juridiske sider (/privacy, /gdpr, /tillid) fra
 * navneområdet `legalPages`. Synkron og uden cookies eller headers, så siderne
 * forbliver statiske; marketingsiderne for TimeTrack er på dansk, derfor
 * dansk som standard.
 */
export function legalPagesT(locale: Locale | string = "da"): LegalPagesT {
  const resolved: Locale = isLocale(locale) ? locale : "da";
  const create = createTranslator as unknown as (opts: {
    locale: string;
    messages: Record<string, unknown>;
    namespace: string;
  }) => LegalPagesT;
  return create({
    locale: resolved,
    messages: {
      legalPages: brandize(catalogMessages("legalPages", legalPages, resolved)),
    },
    namespace: "legalPages",
  });
}
