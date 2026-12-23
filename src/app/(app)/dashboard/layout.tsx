import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { dashboardMessages } from "@/i18n/client-messages";
import { loadInitialShell } from "@/lib/dashboard/initial-shell";
import { AppProviders } from "@/providers/app-providers";
import DashboardShell from "./DashboardShell";

// Providers for de indloggede flader bor her i stedet for i root-layoutet, så
// marketingsiderne ikke skal hente tRPC/React Query og next-intls klientdel.
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [messages, initialShell] = await Promise.all([
    getMessages(),
    loadInitialShell(),
  ]);
  return (
    <NextIntlClientProvider messages={dashboardMessages(messages)}>
      <AppProviders initialShell={initialShell}>
        <DashboardShell>{children}</DashboardShell>
      </AppProviders>
    </NextIntlClientProvider>
  );
}
