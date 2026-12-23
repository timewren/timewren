"use client";

import { useLocale, useMessages } from "next-intl";
import type { ReactNode } from "react";
import { registerClientTexts } from "#i18n/text-catalogs";

/**
 * Giver `syncT` og `sharedT` i browseren de tekster, som layoutets
 * NextIntlClientProvider allerede har sendt, så bundtet ikke bærer alle sprog.
 * Skal ligge lige inden for provideren.
 */
export function ClientTexts({ children }: { children: ReactNode }) {
  registerClientTexts(useLocale(), useMessages());
  return children;
}
