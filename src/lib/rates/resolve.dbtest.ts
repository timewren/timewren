/**
 * The single lookup and the batch lookup must give the same rate for the same
 * entry. Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  memberRates,
  members,
  projects,
  scheduledRateChanges,
  users,
} from "@/lib/db/schema";
import {
  buildRateLookupCache,
  getRateForTimeEntry,
  getRateFromCache,
} from "@/lib/rates/resolve";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const MISSING = "00000000-0000-4000-8000-000000000000";

const ids: Record<string, string | null> = { none: null, missing: MISSING };

async function seedWorld(rates: "member" | "plain"): Promise<Account> {
  const account = await seedAccount();
  const own = { userId: account.userId, organizationId: account.orgId };
  await db
    .update(users)
    .set({ defaultHourlyRate: "100" })
    .where(eq(users.id, account.userId));
  const [rated, unrated] = await db
    .insert(clients)
    .values([
      { ...own, name: "Med sats", defaultHourlyRate: "200" },
      { ...own, name: "Uden sats" },
    ] as never)
    .returning();
  const [ownRate, clientRate, noRate, noClient] = await db
    .insert(projects)
    .values([
      { ...own, name: "Egen", clientId: rated.id, hourlyRate: "300" },
      { ...own, name: "Kundens", clientId: rated.id },
      { ...own, name: "Ingen", clientId: unrated.id },
      { ...own, name: "Uden kunde" },
    ] as never)
    .returning();
  Object.assign(ids, {
    [`${rates}:rated`]: rated.id,
    [`${rates}:unrated`]: unrated.id,
    [`${rates}:ownRate`]: ownRate.id,
    [`${rates}:clientRate`]: clientRate.id,
    [`${rates}:noRate`]: noRate.id,
    [`${rates}:noClient`]: noClient.id,
  });
  await db.insert(scheduledRateChanges).values(
    [
      { ...own, clientId: rated.id, oldRate: "200", newRate: "250" },
      { ...own, projectId: ownRate.id, oldRate: "300", newRate: "350" },
    ].map((c) => ({ ...c, effectiveDate: "2026-11-01" })) as never,
  );
  if (rates === "member") {
    const member = await db.query.members.findFirst({
      where: eq(members.userId, account.userId),
    });
    const scope = { organizationId: account.orgId, memberId: member?.id };
    await db.insert(memberRates).values([
      { ...scope, projectId: ownRate.id, hourlyRate: "900" },
      { ...scope, clientId: rated.id, hourlyRate: "800" },
      { ...scope, hourlyRate: "700" },
    ] as never);
  }
  return account;
}

// [project, client, date, expected with plain rates, expected with member rates]
const CASES = [
  ["ownRate", "rated", undefined, 300, 900],
  ["ownRate", "none", undefined, 300, 900],
  ["ownRate", "unrated", "2026-10-31", 300, 900],
  ["ownRate", "unrated", "2026-11-01", 350, 900],
  ["clientRate", "none", "2026-10-31", 200, 700],
  ["clientRate", "none", "2026-11-01", 250, 700],
  ["clientRate", "rated", undefined, 200, 800],
  ["noRate", "none", undefined, 100, 700],
  ["noRate", "rated", undefined, 200, 800],
  ["noClient", "none", "2026-11-01", 100, 700],
  ["noClient", "rated", "2026-11-01", 250, 800],
  ["none", "rated", undefined, 200, 800],
  ["none", "rated", "2026-11-01", 250, 800],
  ["none", "unrated", undefined, 100, 700],
  ["none", "none", undefined, 100, 700],
  ["missing", "rated", undefined, 200, 800],
  ["missing", "missing", "2026-11-01", 100, 700],
] as const;

describe.skipIf(!enabled)("rate hierarchy", () => {
  const worlds = {} as Record<"plain" | "member", Account>;
  beforeAll(async () => {
    worlds.plain = await seedWorld("plain");
    worlds.member = await seedWorld("member");
  });

  describe.each(["plain", "member"] as const)("%s rates", (kind) => {
    it.each(CASES)("project %s, client %s, date %s", async (...row) => {
      const [projectKey, clientKey, date, plain, member] = row;
      const id = (key: string) => ids[key] ?? ids[`${kind}:${key}`] ?? null;
      const { userId, orgId } = worlds[kind];
      const single = await getRateForTimeEntry(
        db,
        userId,
        id(projectKey),
        id(clientKey),
        orgId,
        date,
      );
      const cache = await buildRateLookupCache(db, userId, orgId);
      const batch = getRateFromCache(
        cache,
        id(projectKey),
        id(clientKey),
        date,
      );
      expect(Number(single)).toBe(kind === "plain" ? plain : member);
      // The project's client is read as JSON, so "200.00" can arrive as "200"
      expect(Number(batch)).toBe(Number(single));
    });
  });
});
