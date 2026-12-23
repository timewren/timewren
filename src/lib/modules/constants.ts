// src/lib/modules/constants.ts

// IMPORTANT: When you add a new key here, EXISTING orgs will have no
// organizationModules row for it (seedNewOrgModules only seeds new orgs).
// You MUST ship a Drizzle migration that inserts a row for every existing org
// (isAvailable: true, isEnabled: false; enterprise gated by plan-tier), or the
// module will be invisible to existing customers and not self-serve enableable.
export const MODULE_KEYS = [
  "projects",
  "reports",
  "clients",
  "invoicing",
  "klippekort",
  "integrations",
  "tasks",
  "enterprise",
  "public_api",
  "browser_extension",
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

/**
 * Bundle applied when migrating existing orgs and via the admin "freelance"
 * preset. Everything except `enterprise`. NOTE: new signups now use
 * `seedNewOrgModules` (opt-in CORE_BUNDLE), not this bundle.
 */
export const FREELANCE_BUNDLE: readonly ModuleKey[] = [
  "projects",
  "reports",
  "clients",
  "invoicing",
  "klippekort",
  "integrations",
  "tasks",
  "public_api",
  "browser_extension",
] as const;

/**
 * Default bundle for orgs created with `metadata.type === "enterprise"`.
 * Internal time tracking + enterprise HR-features, no clients/invoicing.
 */
export const ENTERPRISE_BUNDLE: readonly ModuleKey[] = [
  "projects",
  "reports",
  "tasks",
  "enterprise",
] as const;

/**
 * Kerne-bundle for NYE orgs (opt-in). Disse moduler er tændt fra start;
 * alle øvrige moduler er tilgængelige men slukkede, så brugeren selv kan
 * tænde dem i touren eller under Indstillinger → Moduler.
 */
export const CORE_BUNDLE: readonly ModuleKey[] = [
  "clients",
  "projects",
  "invoicing",
  "reports",
  "klippekort",
] as const;
