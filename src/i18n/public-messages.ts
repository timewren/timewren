import {
  PUBLIC_SYNC_SECTIONS,
  PUBLIC_TEXT_NAMESPACES,
  pickSyncTexts,
} from "./client-messages";
import type { Locale } from "./config";
import { staticMessages } from "./static-catalog";

/**
 * Teksterne, som klientkomponenter på de offentlige sider bruger, på et
 * udtrykkeligt sprog og læst synkront fra det statiske katalog
 * (staticNamespaces i scripts/i18n/catalogs.json): ingen cookies eller
 * headers, så siderne kan forblive statiske.
 */
export function publicClientMessages(locale: Locale): Record<string, unknown> {
  return {
    ...Object.fromEntries(
      (["forms", ...PUBLIC_TEXT_NAMESPACES] as const).map((ns) => [
        ns,
        staticMessages(ns, locale),
      ]),
    ),
    serverSync: pickSyncTexts(
      staticMessages("serverSync", locale),
      PUBLIC_SYNC_SECTIONS,
    ),
  };
}
