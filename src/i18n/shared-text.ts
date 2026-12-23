import { createTranslator } from "next-intl";
import { textMessages } from "#i18n/text-catalogs";
import { brandize } from "./brandize";
import { isLocale, type Locale } from "./config";
import { currentSyncLocale, type TextValues } from "./sync-text";
import type { TextNamespace } from "./text-catalogs/types";

export type SharedNamespace = Exclude<TextNamespace, "serverSync">;

/**
 * Synkron oversættelse fra de små `shared*`-navneområder (delte hjælpere i lib/ som
 * formatering, rapportkolonner og plan-beskeder). Virker på server og i browser.
 * Uden sprog: kaldets (tRPC) eller browserens sprog, ellers dansk.
 */
export function sharedT(
  namespace: SharedNamespace,
  key: string,
  values?: TextValues,
  locale?: Locale | string | null,
): string {
  const resolved: Locale = isLocale(locale) ? locale : currentSyncLocale();
  const create = createTranslator as unknown as (opts: {
    locale: string;
    messages: Record<string, unknown>;
    namespace: string;
  }) => (key: string, values?: TextValues) => string;
  const texts = textMessages(namespace, resolved);
  return create({
    locale: texts.locale,
    messages: { [namespace]: brandize(texts.messages) },
    namespace,
  })(key, values);
}

/** Sproget en delt hjælper bruger: det eksplicitte, ellers det omgivende, ellers dansk. */
export function resolveSharedLocale(locale?: Locale | string | null): Locale {
  return isLocale(locale) ? locale : currentSyncLocale();
}
