import { afterEach, expect, it, vi } from "vitest";
import { checkApiAccountAccess } from "@/lib/api/account-gate";
import { derivePlanGate } from "@/lib/billing/plan-gate";
import { planLimits } from "@/lib/billing/plan-limits";
import { timewrenPlans } from "@/lib/brands/timewren-pricing";
import { db } from "@/lib/db";
import { seedNewOrgModules } from "@/lib/modules/bundles";
import type { ModuleKey } from "@/lib/modules/constants";
import { resolveModules } from "@/lib/trpc/routers/enterprise/middleware";
import { organizationRouter } from "@/lib/trpc/routers/organization";
import { resolvePlanTier } from "@/lib/trpc/trpc";
import { featureValue, planTiers } from "./plan-features";

it.each(timewrenPlans())(
  "matches the billing limits for $tier",
  ({ tier, maxUsers, maxActiveClients }) => {
    const limits = planLimits(tier);
    expect(planTiers).toContain(tier);
    expect(featureValue(tier, "users")).toBe(limits.maxSeats);
    expect(featureValue(tier, "users")).toBe(maxUsers);
    expect(featureValue(tier, "clients")).toBe(maxActiveClients);
    const limit = Number.isFinite(limits.maxActiveClients)
      ? limits.maxActiveClients
      : null;
    for (const count of [2, 3, 9, 10, 100]) {
      const gate = derivePlanGate({
        isFree: tier === "free",
        planTier: tier,
        limits: { maxActiveClients: limit },
        usage: { activeClients: count },
      });
      const displayed = featureValue(tier, "clients");
      expect(
        displayed === null ||
          (typeof displayed === "number" && count < displayed),
      ).toBe(gate.canAddClient);
    }
    expect(featureValue(tier, "invite")).toBe(limits.maxSeats > 1);
    expect(featureValue(tier, "approvals")).toBe(limits.maxSeats > 1);
  },
);

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/auth/active-org", () => ({
  resolveActiveOrgId: async () => "org",
}));
vi.mock("@/lib/enterprise/absence-defaults", () => ({
  ensureDefaultAbsenceTypes: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllEnvs();
});

const features = {
  prepaid: "klippekort",
  portal: "clients",
  accounting: "integrations",
  reports: "reports",
  api: "public_api",
  extension: "browser_extension",
  leave: "enterprise",
  entra: "enterprise",
} as const satisfies Record<string, ModuleKey>;

it.each(planTiers)(
  "matches modules an owner can activate on %s",
  async (tier) => {
    vi.stubEnv("STORE_BILLING_ENABLED", "1");
    const session = { user: { id: "owner" }, activeOrganizationId: "org" };
    type Row = {
      moduleKey: ModuleKey;
      isAvailable: boolean;
      isEnabled: boolean;
    };
    const rows = new Map<ModuleKey, Row>();
    let current: Row | undefined;
    Object.assign(db, {
      insert: () => ({
        values: (seed: Row[]) => ({
          onConflictDoNothing: () => {
            for (const row of seed) rows.set(row.moduleKey, row);
          },
        }),
      }),
      query: {
        users: { findFirst: async () => ({ role: "user" }) },
        members: { findFirst: async () => ({ role: "owner" }) },
        subscriptions: {
          findFirst: async () => ({
            status: tier === "free" ? "free" : "active",
            planTier: tier,
          }),
        },
        organizationModules: {
          findMany: async () => Array.from(rows.values()),
          findFirst: async () => current,
        },
      },
      select: () => ({
        from: () => ({
          where: async () => [{ userId: "owner", role: "owner" }],
        }),
      }),
      update: () => ({
        set: (patch: Partial<Row>) => ({
          where: async () => {
            if (current) Object.assign(current, patch);
          },
        }),
      }),
    });
    await seedNewOrgModules(db, "org");
    expect(await resolvePlanTier({ db, session, orgId: "org" })).toBe(tier);
    const caller = organizationRouter.createCaller({
      db,
      session,
      headers: new Headers(),
    } as never);
    for (const moduleKey of new Set(Object.values(features))) {
      current = rows.get(moduleKey);
      if (current && !current.isEnabled)
        await caller.setModuleEnabled({ moduleKey, enabled: true });
    }
    const modules = await resolveModules(db, "org");
    for (const key of Object.keys(features) as (keyof typeof features)[]) {
      expect(featureValue(tier, key), key).toBe(
        modules.isEnabled(features[key]),
      );
    }
    const denial = await checkApiAccountAccess({
      userId: "owner",
      organizationId: "org",
      access: "write",
    });
    expect(featureValue(tier, "api")).toBe(denial === null);
  },
);
