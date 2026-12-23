/** Forbrugstallene på abonnementssiden følger rollens fakturaadgang. */
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { rolePermissions } from "@/lib/db/schema";
import {
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("omsætningstal", () => {
  it("uden fakturaadgang kan et medlem ikke se organisationens omsætning", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    await db.insert(rolePermissions).values({
      organizationId: owner.orgId,
      roleName: "member",
      moduleKey: "invoices",
      accessLevel: "none",
    } as never);
    await expect(
      webCaller(member).subscription.getUsageStats(),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await webCaller(owner).subscription.getUsageStats();
  });
});
