"use client";

import { ClientTexts } from "@/i18n/ClientTexts";
import {
  applyInitialShell,
  type InitialShell,
} from "@/lib/dashboard/initial-shell-client";
import { ThemeProvider } from "./theme-provider";
import { TRPCProvider } from "./trpc-provider";

/**
 * tRPC/React Query + ThemeProvider (som synker temaet med databasen) til de
 * indloggede flader. Ligger bevidst IKKE i root-layoutet: så slap hele
 * tRPC-/React Query-/superjson-bundtet ud på de offentlige marketingsider,
 * og ThemeProvider fyrede et user.getTheme-kald af for hver anonym besøgende.
 */
export function AppProviders({
  children,
  initialShell,
}: {
  children: React.ReactNode;
  /** Kun dashboardet, og kun med DASHBOARD_SERVER_SHELL=1. */
  initialShell?: InitialShell | null;
}) {
  return (
    <ClientTexts>
      <TRPCProvider
        prepareClient={(client) => applyInitialShell(client, initialShell)}
      >
        <ThemeProvider>{children}</ThemeProvider>
      </TRPCProvider>
    </ClientTexts>
  );
}
