import { createTranslator } from "next-intl";
import type { ReactNode } from "react";
import { brandize } from "./brandize";
import { catalogMessages } from "./catalog-messages";
import legalCopy from "./catalogs/legalCopy";
import type { Locale } from "./config";

export type LegalCopyT = ((
  key: string,
  values?: Record<string, string>,
) => string) & {
  rich: (
    key: string,
    values: Record<string, (chunks: ReactNode) => ReactNode>,
  ) => ReactNode;
};

/**
 * Teksterne til cookie-, privatlivs- og databehandlersiderne (navneområdet
 * `legalCopy`). Synkron og uden cookies eller headers, så siderne forbliver
 * statiske. TimeTracks juridiske sider er på dansk, derfor dansk som standard.
 */
export function legalCopyT(locale: Locale = "da"): LegalCopyT {
  return createTranslator({
    locale,
    messages: brandize(catalogMessages("legalCopy", legalCopy, locale)),
  } as never) as unknown as LegalCopyT;
}
