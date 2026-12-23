import { isLocale, type Locale } from "../config";
import {
  TEXT_NAMESPACES,
  type TextMessages,
  type TextNamespace,
} from "./types";

let activeLocale: Locale | null = null;
let active: Partial<Record<TextNamespace, Record<string, unknown>>> = {};

/**
 * Browserens udgave af `#i18n/text-catalogs`: kun sidens eget sprog, fra de
 * beskeder layoutet har sendt (<ClientTexts>). Et andet ønsket sprog giver
 * også sidens tekster; browseren har ingen andre.
 */
export function textMessages(
  namespace: TextNamespace,
  locale: Locale,
): TextMessages {
  return {
    locale: activeLocale ?? locale,
    messages: active[namespace] ?? {},
  };
}

/**
 * Kaldes under render, før siden første gang bruger en tekst. En indlejret
 * provider lægger sine navneområder til; et sprogskift begynder forfra.
 */
export function registerClientTexts(
  locale: string,
  messages: Record<string, unknown>,
): void {
  if (!isLocale(locale)) return;
  if (locale !== activeLocale) {
    activeLocale = locale;
    active = {};
  }
  for (const namespace of TEXT_NAMESPACES) {
    const own = messages[namespace];
    if (own) active[namespace] = own as Record<string, unknown>;
  }
}
