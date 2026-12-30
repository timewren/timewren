import { NextIntlClientProvider } from "next-intl";
import { ClientTexts } from "@/i18n/ClientTexts";
import {
  PUBLIC_SYNC_SECTIONS,
  PUBLIC_TEXT_NAMESPACES,
  pickSyncTexts,
} from "@/i18n/client-messages";
import { getClientMessages } from "@/i18n/server";

export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { serverSync, ...messages } = await getClientMessages(
    "auth",
    "serverSync",
    ...PUBLIC_TEXT_NAMESPACES,
  );
  return (
    <NextIntlClientProvider
      messages={{
        ...messages,
        serverSync: pickSyncTexts(serverSync, PUBLIC_SYNC_SECTIONS),
      }}
    >
      <ClientTexts>{children}</ClientTexts>
    </NextIntlClientProvider>
  );
}
