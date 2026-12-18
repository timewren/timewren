import {
  FREE_MAX_ACTIVE_CLIENTS,
  PRIVAT_MAX_ACTIVE_CLIENTS,
} from "@/lib/billing/plan-caps";
import { maxSeatsForTier, type PlanTier } from "@/lib/config";
import { MODULE_KEYS, type ModuleKey } from "@/lib/modules/constants";
import type { PlanKey } from "./pricing-copy";

export const planKeys = {
  free: "gratis",
  privat: "privat",
  solo: "selvstaendig",
  team: "team",
  business: "virksomhed",
} as const satisfies Record<PlanTier, PlanKey>;
export const planTiers = Object.keys(planKeys) as PlanTier[];

export function capacity(tier: PlanTier) {
  return {
    maxUsers: maxSeatsForTier(tier),
    maxActiveClients:
      tier === "free"
        ? FREE_MAX_ACTIVE_CLIENTS
        : tier === "privat"
          ? PRIVAT_MAX_ACTIVE_CLIENTS
          : null,
  };
}

// seedNewOrgModules makes every module available. An admin can enable it
// regardless of tier (#1035). A second member still needs a seat.
const access = {
  users: "seats",
  clients: "limit",
  timer: "core",
  manual: "core",
  tasks: "tasks",
  projects: "projects",
  rates: "clients",
  portal: "clients",
  prepaid: "klippekort",
  balance: "klippekort",
  invoices: "invoicing",
  accounting: "integrations",
  calendar: "integrations",
  reports: "reports",
  exportFiles: "reports",
  api: "public_api",
  web: "core",
  desktop: "core",
  ios: "core",
  extension: "browser_extension",
  invite: "multiple",
  shared: "multiple",
  approvals: "multiple", // Managers cannot approve their own timesheets.
  attendance: "enterprise",
  leave: "enterprise",
  flex: "enterprise",
  payroll: "enterprise",
  twoFactor: "core",
  passkeys: "core",
  entra: "enterprise",
  support: "core",
  backup: "core",
  data: "core",
} as const satisfies Record<
  string,
  ModuleKey | "core" | "multiple" | "seats" | "limit"
>;

export type Feature = keyof typeof access;
export const groups = {
  capacity: ["users", "clients"],
  time: ["timer", "manual", "tasks"],
  work: ["projects", "rates", "portal"],
  packages: ["prepaid", "balance"],
  billing: ["invoices", "accounting", "calendar"],
  reporting: ["reports", "exportFiles", "api"],
  apps: ["web", "desktop", "ios", "extension"],
  teamwork: ["invite", "shared", "approvals"],
  staff: ["attendance", "leave", "flex", "payroll"],
  security: ["twoFactor", "passkeys", "entra"],
  service: ["support", "backup", "data"],
} as const satisfies Record<string, readonly Feature[]>;

export function featureValue(tier: PlanTier, key: Feature) {
  const rule = access[key];
  switch (rule) {
    case "seats":
      return capacity(tier).maxUsers;
    case "limit":
      return capacity(tier).maxActiveClients;
    case "multiple":
      return capacity(tier).maxUsers > 1;
    case "core":
      return true;
    default:
      return MODULE_KEYS.includes(rule);
  }
}
