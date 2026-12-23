import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { isSessionOnOtherBrand } from "@/lib/auth/request-brand";
import { db } from "@/lib/db";
import { createRequestMemo } from "@/lib/trpc/request-memo";
import { appRouter } from "@/lib/trpc/routers";
import type { InitialShell } from "./initial-shell-client";

/** Længere må sidens HTML ikke vente; så henter browseren selv, som ellers. */
const MAX_WAIT_MS = 1000;

/**
 * Slået fra som standard (docs/SETUP.MD). Uden flaget henter browseren session
 * og profil, efter at JavaScriptet er kørt.
 */
export function isServerShellEnabled(): boolean {
  return process.env.DASHBOARD_SERVER_SHELL === "1";
}

/**
 * Session, profil, organisation, rolle og abonnement til DashboardShell, slået
 * op med samme kontekst som /api/trpc. `null` ved udløbet session, fejl eller
 * langsom database: så følger siden den almindelige vej i browseren, som også
 * er den, der logger ud.
 */
export async function loadInitialShell(): Promise<InitialShell | null> {
  if (!isServerShellEnabled()) return null;
  const requestHeaders = await headers();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      load(requestHeaders),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), MAX_WAIT_MS);
      }),
    ]);
  } catch (error) {
    console.error("[dashboard] Initial shell data unavailable:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function load(requestHeaders: Headers): Promise<InitialShell | null> {
  const session = await auth.api.getSession({
    headers: requestHeaders,
    // En serverkomponent kan ikke sætte cookies: fornyes sessionen her, får
    // browseren aldrig den nye udløbsdato. Browserens eget kald fornyer den.
    query: { disableRefresh: true },
  });
  if (!session) return null;
  if (await isSessionOnOtherBrand(session, requestHeaders.get("host"))) {
    return null;
  }

  const caller = appRouter.createCaller({
    session,
    db,
    headers: requestHeaders,
    memo: createRequestMemo(),
  });
  // Alt eller intet: DashboardShell afgør betalingsmur og opstart ud fra flere
  // af svarene sammen, og en del af dem kunne vise den forkerte et øjeblik.
  const queries = await Promise.all(
    Object.entries({
      "user.getProfile": caller.user.getProfile(),
      "organization.getCurrent": caller.organization.getCurrent(),
      "organization.getMyRole": caller.organization.getMyRole(),
      "rolePermissions.getMyPermissions":
        caller.rolePermissions.getMyPermissions(),
      "rolePermissions.getMyRole": caller.rolePermissions.getMyRole(),
      "subscription.getDetails": caller.subscription.getDetails(),
      "subscription.billingEnabled": caller.subscription.billingEnabled(),
    }).map(
      async ([path, answer]) =>
        [path, await (answer as Promise<unknown>)] as const,
    ),
  );
  return {
    session: {
      ...session,
      // Tokenet er cookiens værdi og hører ikke hjemme i HTML'en.
      session: { ...session.session, token: "" },
      // Serverens type mangler pluginfelterne (2FA, rolle), som objektet har.
    } as InitialShell["session"],
    queries,
  };
}
