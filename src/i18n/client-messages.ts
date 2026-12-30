import { isDemoMode } from "@/lib/demo/demo-mode";

/**
 * Navneområder der kun læses på serveren (tRPC-fejl, mails, eksport
 * via getT/createTranslator). Ingen klientkomponent bruger dem, så dashboard-
 * og admin-layoutet sender dem ikke med i HTML'en som RSC-payload.
 * Testen client-messages.test.ts fejler, hvis en klientfil begynder at bruge
 * ét af dem.
 */
export const SERVER_ONLY_NAMESPACES = [
  "serverErrors",
  "serverExports",
  "serverMisc",
  "emails",
  "emailsAuth",
  "emailsBilling",
  "emailsDrip",
  "emailsReports",
] as const;

const SERVER_ONLY = new Set<string>(SERVER_ONLY_NAMESPACES);

/** Kun den offentlige demo (DEMO_MODE=1) viser demo-teksterne. */
const DEMO_NAMESPACE = "demo";

/**
 * Delene af `serverSync`, som kode i browseren læser med `syncT`. Resten er
 * serverens (zod, webhooks, integrationer). client-messages.test.ts fejler,
 * hvis klientkode bruger en del, der ikke sendes.
 */
export const APP_SYNC_SECTIONS = [
  "billedLock",
  "common",
  "enterprise",
  "friendly",
] as const;

/** Offentlige sider, portalen og /auth har kun de venlige fejltekster. */
export const PUBLIC_SYNC_SECTIONS = ["friendly"] as const;

/** Navneområder til `sharedT` på offentlige sider, i portalen og på /auth. */
export const PUBLIC_TEXT_NAMESPACES = ["sharedFormat"] as const;
export const PORTAL_TEXT_NAMESPACES = ["sharedFormat", "sharedExport"] as const;

/** `serverSync` med kun de nævnte dele, til <ClientTexts>. */
export function pickSyncTexts(
  serverSync: unknown,
  sections: readonly string[],
): Record<string, unknown> {
  const all = (serverSync ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    sections.filter((key) => key in all).map((key) => [key, all[key]]),
  );
}

/**
 * Beskeder til <NextIntlClientProvider>: hele kataloget minus serverens egne
 * (og demo-teksterne uden for demoen, så andre instanser får samme payload).
 */
export function withoutServerNamespaces<T extends Record<string, unknown>>(
  messages: T,
): Partial<T> {
  const demo = isDemoMode();
  return Object.fromEntries(
    Object.entries(messages)
      .filter(([ns]) => !SERVER_ONLY.has(ns) && (demo || ns !== DEMO_NAMESPACE))
      .map(([ns, texts]) =>
        ns === "serverSync"
          ? [ns, pickSyncTexts(texts, APP_SYNC_SECTIONS)]
          : [ns, texts],
      ),
  ) as Partial<T>;
}

/**
 * Admin-fladens tekster. `/dashboard/admin` sender kun videre til `/admin`,
 * som har sit eget layout. `adminShell` er med i dashboardet, fordi
 * ImpersonationBanner i DashboardShell bruger det.
 */
export const ADMIN_SECTION_NAMESPACES = [
  "adminActivity",
  "adminBroadcasts",
  "adminMonitoring",
  "adminRoadmap",
  "adminSettings",
  "adminUsers",
] as const;

/**
 * Tekster, som kun siderne under /dashboard/enterprise bruger; sektionens eget
 * layout sender dem. `enterpriseAudit` bruges også af organisationens log.
 */
export const ENTERPRISE_SECTION_NAMESPACES = [
  "enterprise",
  "enterpriseCommon",
  "enterpriseComponents",
  "enterprisePayroll",
  "enterpriseReports",
  "enterpriseSettings",
  "enterpriseTimesheet",
] as const;

const SECTION_ONLY = new Set<string>([
  ...ADMIN_SECTION_NAMESPACES,
  ...ENTERPRISE_SECTION_NAMESPACES,
]);

/** Dashboardets beskeder: uden de tekster, som kun en sektion bruger. */
export function dashboardMessages<T extends Record<string, unknown>>(
  messages: T,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(withoutServerNamespaces(messages)).filter(
      ([ns]) => !SECTION_ONLY.has(ns),
    ),
  ) as Partial<T>;
}

/** Kun de tekster, enterprise-sektionen lægger oven på dashboardets. */
export function enterpriseSectionMessages(
  messages: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    ENTERPRISE_SECTION_NAMESPACES.map((ns) => [ns, messages[ns]]),
  );
}
