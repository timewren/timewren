/**
 * Grundlæggerrabatten følger organisationens abonnement, som købet bruger, og
 * ikke den person, der er logget ind.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { members, subscriptions } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  setActiveOrg,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("foundingTier.getMyTier", () => {
  let founder: Account;
  let other: Account;
  let founderAdmin: Account;

  /** Rabatten, som `who` ser, når `where`s organisation er valgt. */
  const seen = async (who: Account, where: Account) => {
    await setActiveOrg(who.userId, where.orgId);
    const caller = webCaller({ ...who, orgId: where.orgId });
    return (await caller.foundingTier.getMyTier())?.discountPercent ?? null;
  };

  beforeAll(async () => {
    founder = await seedAccount();
    other = await seedAccount();
    founderAdmin = await seedMember(founder, { role: "admin" });
    await db
      .update(subscriptions)
      .set({ foundingTier: "founding_member", discountPercent: 25 })
      .where(eq(subscriptions.organizationId, founder.orgId));
    await db.insert(members).values({
      id: `founder-in-other-${founder.userId}`,
      organizationId: other.orgId,
      userId: founder.userId,
      role: "admin",
    } as never);
  });

  it("vises for grundlæggeren i den organisation, der har rabatten", async () => {
    expect(await seen(founder, founder)).toBe(25);
  });

  it("vises for en anden administrator i samme organisation", async () => {
    expect(await seen(founderAdmin, founder)).toBe(25);
  });

  it("vises ikke for grundlæggeren i en anden organisation", async () => {
    expect(await seen(founder, other)).toBeNull();
  });

  it("vises ikke for ejeren af en organisation uden rabatten", async () => {
    expect(await seen(other, other)).toBeNull();
  });
});
