import { type Catalogs, catalogMessages } from "../catalog-messages";
import enterpriseReports from "../catalogs/enterpriseReports";
import serverSync from "../catalogs/serverSync";
import sharedExport from "../catalogs/sharedExport";
import sharedFormat from "../catalogs/sharedFormat";
import sharedLabels from "../catalogs/sharedLabels";
import sharedReports from "../catalogs/sharedReports";
import type { Locale } from "../config";
import type { TextMessages, TextNamespace } from "./types";

const CATALOGS: Record<TextNamespace, Catalogs> = {
  enterpriseReports,
  serverSync,
  sharedExport,
  sharedFormat,
  sharedLabels,
  sharedReports,
};

/**
 * Serverens udgave af `#i18n/text-catalogs`: alle sprog, for et kald kan bede
 * om et hvilket som helst (modtagerens sprog i en mail, brugerens i tRPC).
 * Browseren får ./browser.ts gennem "imports" i package.json.
 */
export function textMessages(
  namespace: TextNamespace,
  locale: Locale,
): TextMessages {
  return {
    locale,
    messages: catalogMessages(namespace, CATALOGS[namespace], locale),
  };
}

/** Kun browseren har et lager. Serveren deler modulet mellem brugere. */
export function registerClientTexts(
  _locale: string,
  _messages: Record<string, unknown>,
): void {}
