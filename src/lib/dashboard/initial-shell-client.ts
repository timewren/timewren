import type { QueryClient } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";

/** Det, serveren sender med dashboardets HTML (initial-shell.ts). */
export interface InitialShell {
  session: NonNullable<Parameters<typeof authClient.hydrateSession>[0]>;
  /** tRPC-sti og svar, for queries uden input. */
  queries: (readonly [path: string, data: unknown])[];
}

let claimed: InitialShell | null = null;

/**
 * Kun de første data i dokumentet bruges. Går en bruger tilbage til dashboardet
 * efter at have logget ud, kan routeren vise det gamle svar igen, og det må
 * hverken logge nogen ind eller vise den forrige brugers profil.
 */
function claim(initial: InitialShell): boolean {
  claimed ??= initial;
  return claimed === initial;
}

/**
 * Lægger serverens svar i sessionlageret og query-cachen, før DashboardShell
 * første gang læser dem. Browseren tjekker stadig selv sessionen bagefter.
 */
export function applyInitialShell(
  client: QueryClient,
  initial: InitialShell | null | undefined,
): void {
  if (typeof window === "undefined" || !initial || !claim(initial)) return;
  authClient.hydrateSession(initial.session);
  for (const [path, data] of initial.queries) {
    client.setQueryData([path.split("."), { type: "query" }], data);
  }
}
