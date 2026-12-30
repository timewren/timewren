/**
 * Admin opretter kun en abonnementsrække, når det er entydigt, hvilken
 * organisation den hører til. Gælder manuel adgang og synk fra Alunta. Alunta
 * er en attrap.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listed = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock("@/lib/alunta", async (original) => ({
  ...(await original<typeof import("@/lib/alunta")>()),
  alunta: {
    subscriptions: {
      list: async () => ({ data: listed.data, meta: { last_page: 1 } }),
    },
  },
}));

import daUsers from "@/i18n/messages/da/adminUsers.json";
import { resolveActiveSubscription } from "@/lib/billing/governing-subscription";
import { createRowForUser } from "@/lib/billing/new-row-organization";
import { db } from "@/lib/db";
import { members, organizations, subscriptions, users } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { untilWaiting } from "./until-waiting";

const enabled = process.env.TT_DB_TESTS === "1";
const MESSAGES = daUsers.billing.notCreated;

describe.skipIf(!enabled)("ny abonnementsrække fra admin", () => {
  let admin: Account;

  beforeEach(async () => {
    listed.data = [];
    admin = await seedAccount();
    await db
      .update(users)
      .set({ role: "admin" })
      .where(eq(users.id, admin.userId));
  });

  const rows = (userId: string) =>
    db.query.subscriptions.findMany({
      where: eq(subscriptions.userId, userId),
    });
  const withoutRow = async () => {
    const account = await seedAccount();
    await db
      .delete(subscriptions)
      .where(eq(subscriptions.userId, account.userId));
    return account;
  };
  const leave = (userId: string) =>
    db.delete(members).where(eq(members.userId, userId));
  const join = (userId: string, organizationId: string, role = "owner") =>
    db
      .insert(members)
      .values({ id: randomUUID(), organizationId, userId, role } as never);

  const grant = (userId: string) =>
    webCaller(admin).admin.setManualSubscription({
      userId,
      endDate: null,
      reason: "prøve",
    });
  const atAlunta = (
    userId: string,
    status = "active",
    end_date: string | null = null,
  ) => ({
    uuid: `sub-${userId}`,
    status,
    end_date,
    interval: 1,
    customer: { uuid: `kunde-${userId}`, external_customer_id: userId },
  });
  const sync = (...userIds: string[]) => {
    listed.data = userIds.map((id) => atAlunta(id));
    return webCaller(admin).admin.syncFromAlunta();
  };

  /** Brugere, hvor organisationen ikke er entydig. */
  const UNCLEAR = {
    none: async () => {
      const { userId } = await withoutRow();
      await leave(userId);
      return userId;
    },
    several: async () => {
      const { userId } = await withoutRow();
      await join(userId, (await withoutRow()).orgId);
      return userId;
    },
    notAdmin: async () => (await seedMember(await withoutRow())).userId,
    taken: async () =>
      (await seedMember(await seedAccount(), { role: "admin" })).userId,
  };
  const REASONS = Object.keys(UNCLEAR) as (keyof typeof UNCLEAR)[];
  /** Organisationen har kun en række, der ikke er knyttet til den endnu. */
  const oldRow = (userId: string) =>
    db
      .update(subscriptions)
      .set({ organizationId: null })
      .where(eq(subscriptions.userId, userId));

  it("manuel adgang får brugerens eneste organisation", async () => {
    const { userId, orgId } = await withoutRow();
    await grant(userId);
    expect(await rows(userId)).toMatchObject([
      { organizationId: orgId, status: "active", isTrial: false },
    ]);
    // Også de andre i organisationen får adgangen
    expect(
      await resolveActiveSubscription(db, orgId, admin.userId),
    ).toMatchObject({ userId });
  });

  it("en administrator i organisationen kan også få rækken", async () => {
    const owner = await withoutRow();
    const { userId } = await seedMember(owner, { role: "admin" });
    await grant(userId);
    expect(await rows(userId)).toMatchObject([{ organizationId: owner.orgId }]);
  });

  it.each(REASONS)(
    "manuel adgang opretter intet og siger hvorfor: %s",
    async (reason) => {
      const userId = await UNCLEAR[reason]();
      await expect(grant(userId)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: MESSAGES[reason],
      });
      expect(await rows(userId)).toEqual([]);
    },
  );

  it.each(["owner", "admin"] as const)(
    "en %s med en gammel række: der laves ikke en ny ved siden af",
    async (role) => {
      const owner = await (role === "owner" ? seedAccount() : withoutRow());
      const other =
        role === "owner" ? owner : await seedMember(owner, { role });
      if (role === "admin") {
        await db.insert(subscriptions).values({
          userId: other.userId,
          billingCycle: "monthly",
          trialEndsAt: new Date(),
        });
      }
      await oldRow(other.userId);
      const { userId } = await seedMember(owner, { role: "admin" });
      await expect(grant(userId)).rejects.toMatchObject({
        message: MESSAGES.taken,
      });
      expect(await sync(userId)).toMatchObject({
        created: 0,
        withoutOrganization: [{ id: `sub-${userId}`, reason: "taken" }],
      });
      expect(await rows(userId)).toEqual([]);
      // Den gamle række er stadig den, der gælder for dens bruger
      expect(
        await resolveActiveSubscription(db, owner.orgId, other.userId),
      ).toMatchObject({ userId: other.userId });
    },
  );

  it("et almindeligt medlems egen gamle række spærrer ikke", async () => {
    const owner = await withoutRow();
    const { userId } = await seedMember(owner);
    await db.insert(subscriptions).values({
      userId,
      billingCycle: "monthly",
      trialEndsAt: new Date(),
    });
    await grant(owner.userId);
    expect(await rows(owner.userId)).toMatchObject([
      { organizationId: owner.orgId },
    ]);
  });

  it.each([
    ["uden organisation", () => null],
    ["med organisation", (orgId: string) => orgId],
  ] as const)("en eksisterende række %s kan stadig rettes", async (_, org) => {
    const { userId, orgId } = await seedAccount();
    await join(userId, (await withoutRow()).orgId);
    const organizationId = org(orgId);
    await db
      .update(subscriptions)
      .set({ organizationId, status: "canceled" })
      .where(eq(subscriptions.userId, userId));
    await grant(userId);
    expect(await rows(userId)).toMatchObject([
      { organizationId, status: "active" },
    ]);
    // Synk retter den også, uden at melde den som sprunget over
    expect(await sync(userId)).toMatchObject({
      synced: 1,
      skipped: 0,
      withoutOrganization: [],
    });
    expect(await rows(userId)).toMatchObject([
      { organizationId, aluntaSubscriptionId: `sub-${userId}` },
    ]);
  });

  it("synk opretter og retter resten, når nogle springes over", async () => {
    const first = await withoutRow();
    const last = await withoutRow();
    const known = await seedAccount();
    const unclear: string[] = [];
    for (const reason of REASONS) unclear.push(await UNCLEAR[reason]());
    const result = await sync(
      first.userId,
      ...unclear,
      known.userId,
      last.userId,
    );
    expect(result).toMatchObject({
      created: 2,
      synced: 1,
      skipped: 4,
      withoutOrganization: REASONS.map((reason, i) => ({
        id: `sub-${unclear[i]}`,
        reason,
      })),
      errors: [],
    });
    for (const { userId, orgId } of [first, last, known]) {
      expect(await rows(userId)).toMatchObject([
        { organizationId: orgId, aluntaSubscriptionId: `sub-${userId}` },
      ]);
    }
    for (const userId of unclear) expect(await rows(userId)).toEqual([]);
  });

  it.each([
    ["to tildelinger", (userId: string) => grant(userId)],
    ["en tildeling og en synk", (userId: string) => sync(userId)],
  ] as const)(
    "%s på samme tid giver organisationen én række",
    async (_, second) => {
      const owner = await withoutRow();
      const other = await seedMember(owner, { role: "admin" });
      // Begge har set organisationen som ledig og står ved at oprette rækken
      const both = await db.transaction(async (gate) => {
        await gate
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.id, owner.orgId))
          .for("update");
        const results = Promise.allSettled([
          grant(owner.userId),
          second(other.userId),
        ]);
        await untilWaiting(gate, 2);
        return { results };
      });
      // Den afviste får grunden, ikke en databasefejl
      const [one, two] = await both.results;
      if (one.status === "rejected") {
        expect(one.reason).toMatchObject({ message: MESSAGES.taken });
      } else if (two.status === "rejected") {
        expect(two.reason).toMatchObject({ message: MESSAGES.taken });
      } else {
        expect(two.value).toMatchObject({
          created: 0,
          withoutOrganization: [{ reason: "taken" }],
          errors: [],
        });
      }
      expect([
        ...(await rows(owner.userId)),
        ...(await rows(other.userId)),
      ]).toMatchObject([{ organizationId: owner.orgId }]);
    },
  );

  it("holder ikke et køb eller en webhook i samme organisation tilbage", async () => {
    const owner = await withoutRow();
    const buyer = await seedMember(owner);
    const changed = await seedMember(owner);
    const base = { billingCycle: "monthly", trialEndsAt: new Date() };
    await db.insert(subscriptions).values({ ...base, userId: changed.userId });
    await createRowForUser(db, owner.userId, async (tx, organizationId) => {
      await tx
        .insert(subscriptions)
        .values({ ...base, userId: owner.userId, organizationId });
      // Rækken er oprettet, men transaktionen er ikke færdig
      await db.transaction(async (other) => {
        await other.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await other
          .insert(subscriptions)
          .values({ ...base, userId: buyer.userId, organizationId });
        await other
          .update(subscriptions)
          .set({ status: "active", organizationId })
          .where(eq(subscriptions.userId, changed.userId));
      });
    });
    expect(await rows(owner.userId)).toHaveLength(1);
    expect(await rows(buyer.userId)).toHaveLength(1);
    expect(await rows(changed.userId)).toMatchObject([{ status: "active" }]);
  });

  it.each([
    ["passeret", -1, false],
    ["ikke nået", 1, true],
  ] as const)(
    "opsagt med en slutdato, der er %s: meldes kun, når det stadig løber",
    async (_, days, told) => {
      const userId = await UNCLEAR.several();
      const end = new Date(Date.now() + days * 86_400_000).toISOString();
      listed.data = [atAlunta(userId, "under_cancellation", end)];
      const { withoutOrganization } =
        await webCaller(admin).admin.syncFromAlunta();
      expect(withoutOrganization).toEqual(
        told ? [{ id: `sub-${userId}`, reason: "several" }] : [],
      );
    },
  );

  it("en ukendt kunde og et sluttet abonnement meldes ikke", async () => {
    listed.data = [
      atAlunta("ukendt"),
      atAlunta(await UNCLEAR.several(), "cancelled"),
    ];
    expect(await webCaller(admin).admin.syncFromAlunta()).toMatchObject({
      created: 0,
      skipped: 2,
      withoutOrganization: [],
    });
  });
});
