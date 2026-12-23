/**
 * Portal-links, portalens domæne, moms og Alunta-koblinger følger rollens
 * moduladgang og medlemmets kundeadgang.
 */
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clientPortalAccess,
  portalBranding,
  rolePermissions,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient } from "./db-seed";

// Syntetisk nøgle: portal-links og webhook-tokens gemmes krypteret
vi.stubEnv("ENCRYPTION_KEY", "ab".repeat(32));

const enabled = process.env.TT_DB_TESTS === "1";
const denied = { code: "FORBIDDEN" };

async function setLevel(
  owner: Account,
  moduleKey: string,
  accessLevel: "none" | "read",
) {
  await db.insert(rolePermissions).values({
    organizationId: owner.orgId,
    roleName: "member",
    moduleKey,
    accessLevel,
  } as never);
}

describe.skipIf(!enabled)("rolleadgang på portal, moms og Alunta", () => {
  it("uden fakturaadgang kan man ikke udstede eller hente et portallink", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner);
    await setLevel(owner, "invoices", "none");
    await webCaller(owner).clientPortalAccess.createTokenAccess({
      clientId: client.id,
    });
    const [access] = await db.select().from(clientPortalAccess).limit(1);
    const caller = webCaller(member);
    await expect(
      caller.clientPortalAccess.createTokenAccess({ clientId: client.id }),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.clientPortalAccess.getPortalUrl({ accessId: access.id }),
    ).rejects.toMatchObject(denied);
    await expect(caller.vat.getVatOverview()).rejects.toMatchObject(denied);
  });

  it("uden skriveadgang til indstillinger kan man ikke ændre portalens domæne", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    await setLevel(owner, "settings", "read");
    await db.insert(portalBranding).values({
      userId: owner.userId,
      organizationId: owner.orgId,
      brandName: "Firma",
    });
    await expect(
      webCaller(member).portalBranding.setCustomDomain({
        customDomain: "portal.example.test",
      }),
    ).rejects.toMatchObject(denied);
    await expect(
      webCaller(member).portalBranding.updateBasic({ brandName: "Andet" }),
    ).rejects.toMatchObject(denied);
    await webCaller(owner).portalBranding.updateBasic({ brandName: "Nyt" });
  });

  it("Alunta-koblinger kræver klippekort-adgang og adgang til kunden", async () => {
    const owner = await seedAccount();
    const own = await seedClient(owner);
    const other = await seedClient(owner);
    const member = await seedMember(owner, { clientIds: [own.id] });
    const mapping = {
      aluntaPlanUuid: "plan-test",
      aluntaPlanName: "Plan",
      hoursPerPeriod: 5,
      hourlyRate: 500,
    };
    await webCaller(owner).aluntaKlippekort.createMapping({
      ...mapping,
      clientId: other.id,
    });
    const caller = webCaller(member).aluntaKlippekort;
    expect(await caller.listMappings()).toEqual([]);
    await expect(
      caller.getMappingForClient({ clientId: other.id }),
    ).rejects.toMatchObject(denied);
    await caller.createMapping({ ...mapping, clientId: own.id });
    await setLevel(owner, "klippekort", "read");
    await expect(caller.regenerateToken()).rejects.toMatchObject(denied);
  });
});
