"use client";

import { NextIntlClientProvider, useLocale, useMessages } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { ClientTexts } from "./ClientTexts";

/**
 * Lægger en sektions tekster oven på layoutets. En indlejret
 * NextIntlClientProvider erstatter forælderens beskeder; flettes de på
 * serveren, sendes de fælles tekster to gange.
 */
export function SectionMessages({
  messages,
  children,
}: {
  messages: Record<string, unknown>;
  children: ReactNode;
}) {
  const parent = useMessages();
  const merged = useMemo(
    () => ({ ...parent, ...messages }),
    [parent, messages],
  );
  return (
    <NextIntlClientProvider locale={useLocale()} messages={merged}>
      <ClientTexts>{children}</ClientTexts>
    </NextIntlClientProvider>
  );
}
