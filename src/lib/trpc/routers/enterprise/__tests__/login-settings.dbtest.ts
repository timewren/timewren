/**
 * Login-indstillingerne mod rigtig Postgres (#1629): kravet om Microsoft-login
 * og organisationens tenant-ID følges ad, også når to ændringer sker samtidig.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import messages from "@/i18n/messages/da/serverErrors.json";
import { db } from "@/lib/db";
import {
  accounts,
  orgAuditLogs,
  organizationModules,
  organizations,
  orgVerifiedDomains,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "../../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const TENANT_REQUIRED = messages.enterprise.sso.tenantRequired;
const TURN_OFF_FIRST = messages.enterprise.sso.turnOffRequirementFirst;

interface LoginState {
  ssoTenantId: string | null;
  requireSsoForDomains: boolean;
}

/** Organisation, der opfylder de øvrige betingelser for kravet. */
async function seedOrg(state: LoginState): Promise<Account> {
  const account = await seedAccount();
  await db.insert(organizationModules).values({
    organizationId: account.orgId,
    moduleKey: "enterprise",
    isAvailable: true,
    isEnabled: true,
  } as never);
  await db.insert(orgVerifiedDomains).values({
    organizationId: account.orgId,
    domain: `${randomUUID()}.example`,
    verificationToken: randomUUID(),
    status: "verified",
    verifiedAt: new Date(),
    createdBy: account.userId,
  });
  await db.insert(accounts).values({
    id: randomUUID(),
    accountId: randomUUID(),
    providerId: "microsoft-entra-id",
    userId: account.userId,
  } as never);
  await db
    .update(organizations)
    .set(state)
    .where(eq(organizations.id, account.orgId));
  return account;
}

const update = (
  account: Account,
  input: Parameters<
    ReturnType<typeof webCaller>["enterprise"]["updateLoginSettings"]
  >[0],
) => webCaller(account).enterprise.updateLoginSettings(input);

async function stored(account: Account) {
  const [row] = await db
    .select({
      ssoTenantId: organizations.ssoTenantId,
      requireSsoForDomains: organizations.requireSsoForDomains,
      autoJoinDefaultRole: organizations.autoJoinDefaultRole,
    })
    .from(organizations)
    .where(eq(organizations.id, account.orgId));
  return row;
}

async function auditCount(account: Account) {
  const rows = await db
    .select({ id: orgAuditLogs.id })
    .from(orgAuditLogs)
    .where(eq(orgAuditLogs.organizationId, account.orgId));
  return rows.length;
}

/** Backends, der venter på en lås i en forespørgsel mod organisationerne. */
async function lockWaiters(): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND pid <> pg_backend_pid() AND query ILIKE '%"organizations"%'
  `);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Holder organisationens række låst, starter ændringerne én ad gangen, venter
 * til hver står i kø i Postgres, og slipper så rækken. De får låsen i den
 * rækkefølge, de kom i kø.
 */
async function raceBehindGate(
  account: Account,
  start: (() => Promise<unknown>)[],
) {
  // Første kald opretter ejerens medarbejderprofil, som også ville vente på
  // organisationens række.
  await webCaller(account).enterprise.getLoginSettings();
  let release!: () => void;
  const released = new Promise<void>((r) => {
    release = r;
  });
  let held!: () => void;
  const isHeld = new Promise<void>((r) => {
    held = r;
  });
  const gate = db.transaction(async (tx) => {
    await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, account.orgId))
      .for("update");
    held();
    await released;
  });
  await isHeld;

  const racers: Promise<unknown>[] = [];
  try {
    for (const run of start) {
      racers.push(run());
      const deadline = Date.now() + 10_000;
      while ((await lockWaiters()) < racers.length) {
        if (Date.now() > deadline) {
          throw new Error("ændringerne kom ikke i kø bag den låste række");
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    }
  } finally {
    release();
    await gate;
  }
  return Promise.allSettled(racers);
}

describe.runIf(enabled)("enterprise: krav om Microsoft-login og tenant", () => {
  beforeAll(() => {
    vi.stubEnv("MICROSOFT_CLIENT_ID", "test-client");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "test-client-secret");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("afviser kravet uden tenant og siger, hvor tenant-ID'et findes", async () => {
    const org = await seedOrg({
      ssoTenantId: null,
      requireSsoForDomains: false,
    });
    await expect(
      update(org, { requireSsoForDomains: true }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TENANT_REQUIRED });
    expect(TENANT_REQUIRED).toContain("Microsoft Entra ID → Overview");
    expect(await stored(org)).toMatchObject({
      ssoTenantId: null,
      requireSsoForDomains: false,
    });
    expect(await auditCount(org)).toBe(0);
  });

  it("slår kravet til med en gemt tenant", async () => {
    const org = await seedOrg({
      ssoTenantId: TENANT,
      requireSsoForDomains: false,
    });
    await update(org, { requireSsoForDomains: true });
    expect(await stored(org)).toMatchObject({
      ssoTenantId: TENANT,
      requireSsoForDomains: true,
    });
  });

  it("slår kravet til med tenant i samme kald", async () => {
    const org = await seedOrg({
      ssoTenantId: null,
      requireSsoForDomains: false,
    });
    await update(org, { requireSsoForDomains: true, ssoTenantId: TENANT });
    expect(await stored(org)).toMatchObject({
      ssoTenantId: TENANT,
      requireSsoForDomains: true,
    });
  });

  it("afviser kravet, når samme kald tømmer tenant", async () => {
    const org = await seedOrg({
      ssoTenantId: TENANT,
      requireSsoForDomains: false,
    });
    await expect(
      update(org, { requireSsoForDomains: true, ssoTenantId: null }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TENANT_REQUIRED });
    expect(await stored(org)).toMatchObject({
      ssoTenantId: TENANT,
      requireSsoForDomains: false,
    });
  });

  it.each([
    ["fjernes", null],
    ["tømmes", ""],
    ["kun er mellemrum", "   "],
  ])("beholder tenant og krav, når tenant %s", async (_name, value) => {
    const org = await seedOrg({
      ssoTenantId: TENANT,
      requireSsoForDomains: true,
    });
    await expect(
      update(org, { ssoTenantId: value, autoJoinDefaultRole: "manager" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: TURN_OFF_FIRST });
    // Hele kaldet afvises, og intet slås fra
    expect(await stored(org)).toEqual({
      ssoTenantId: TENANT,
      requireSsoForDomains: true,
      autoJoinDefaultRole: "member",
    });
    expect(await auditCount(org)).toBe(0);
  });

  it("skifter til en anden gyldig tenant, mens kravet er slået til", async () => {
    const org = await seedOrg({
      ssoTenantId: TENANT,
      requireSsoForDomains: true,
    });
    await update(org, { ssoTenantId: OTHER_TENANT });
    expect(await stored(org)).toMatchObject({
      ssoTenantId: OTHER_TENANT,
      requireSsoForDomains: true,
    });
  });

  it("fjerner tenant, når kravet er slået fra eller slås fra i samme kald", async () => {
    const off = await seedOrg({
      ssoTenantId: TENANT,
      requireSsoForDomains: false,
    });
    await update(off, { ssoTenantId: null });
    expect((await stored(off)).ssoTenantId).toBeNull();

    const both = await seedOrg({
      ssoTenantId: TENANT,
      requireSsoForDomains: true,
    });
    await update(both, { ssoTenantId: null, requireSsoForDomains: false });
    expect(await stored(both)).toMatchObject({
      ssoTenantId: null,
      requireSsoForDomains: false,
    });
  });

  describe("organisationer, der allerede har kravet uden tenant", () => {
    const seedExisting = () =>
      seedOrg({ ssoTenantId: null, requireSsoForDomains: true });

    it("gemmer andre felter, også når formularen sender det tomme felt med", async () => {
      const org = await seedExisting();
      await update(org, { ssoTenantId: null, autoJoinDefaultRole: "manager" });
      expect(await stored(org)).toEqual({
        ssoTenantId: null,
        requireSsoForDomains: true,
        autoJoinDefaultRole: "manager",
      });
      await update(org, { autoJoinDefaultRole: "member" });
      expect(await stored(org)).toEqual({
        ssoTenantId: null,
        requireSsoForDomains: true,
        autoJoinDefaultRole: "member",
      });
    });

    it("kan udfylde tenant", async () => {
      const org = await seedExisting();
      await update(org, { ssoTenantId: TENANT });
      expect(await stored(org)).toMatchObject({
        ssoTenantId: TENANT,
        requireSsoForDomains: true,
      });
    });

    it("kan slå kravet fra, og derefter kræver det en tenant", async () => {
      const org = await seedExisting();
      await update(org, { requireSsoForDomains: false });
      expect((await stored(org)).requireSsoForDomains).toBe(false);
      await expect(
        update(org, { requireSsoForDomains: true }),
      ).rejects.toMatchObject({ message: TENANT_REQUIRED });
    });
  });

  describe("samtidige ændringer", () => {
    it("tenant fjernes først: kravet afvises", async () => {
      const org = await seedOrg({
        ssoTenantId: TENANT,
        requireSsoForDomains: false,
      });
      const [remove, require] = await raceBehindGate(org, [
        () => update(org, { ssoTenantId: null }),
        () => update(org, { requireSsoForDomains: true }),
      ]);
      expect(remove.status).toBe("fulfilled");
      expect(require).toMatchObject({
        status: "rejected",
        reason: { message: TENANT_REQUIRED },
      });
      expect(await stored(org)).toMatchObject({
        ssoTenantId: null,
        requireSsoForDomains: false,
      });
    });

    it("kravet slås til først: tenant bliver stående", async () => {
      const org = await seedOrg({
        ssoTenantId: TENANT,
        requireSsoForDomains: false,
      });
      const [require, remove] = await raceBehindGate(org, [
        () => update(org, { requireSsoForDomains: true }),
        () => update(org, { ssoTenantId: null }),
      ]);
      expect(require.status).toBe("fulfilled");
      expect(remove).toMatchObject({
        status: "rejected",
        reason: { message: TURN_OFF_FIRST },
      });
      expect(await stored(org)).toMatchObject({
        ssoTenantId: TENANT,
        requireSsoForDomains: true,
      });
    });
  });
});
