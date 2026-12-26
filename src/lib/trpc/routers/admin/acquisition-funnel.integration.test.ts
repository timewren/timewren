import type { inferRouterContext } from "@trpc/server";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";
import { adminAnalyticsRouter } from "./analytics";

vi.mock("../../trpc", async () => {
  const { initTRPC } = await import("@trpc/server");
  const t = initTRPC
    .context<{
      db: ReturnType<typeof drizzle<typeof schema>>;
      session: { user: { id: string } };
      headers: Headers;
    }>()
    .create();
  return {
    router: t.router,
    adminProcedure: t.procedure,
    supporterProcedure: t.procedure,
  };
});
vi.mock("./shared", () => ({ logAdminAction: vi.fn() }));

const umami = vi.hoisted(() => ({
  sites: [] as string[],
  // The length of the asked period, so a wrong period gives a wrong number
  visitors: vi.fn(
    async (_ids: string[], from: Date, to: Date) =>
      (to.getTime() - from.getTime()) / 3_600_000,
  ),
}));
vi.mock("@/lib/umami", () => ({
  umamiSitesFor: () => umami.sites,
  getVisitorsBetween: umami.visitors,
}));

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "acquisition funnel (#1387)",
  () => {
    const database = isolatedTestDatabase();
    const sql = testPostgres({ max: 1, database: database.name });
    const db = drizzle(sql, { schema });
    type Context = inferRouterContext<typeof adminAnalyticsRouter>;
    const session = { user: { id: "admin" } } as Context["session"];
    const caller = adminAnalyticsRouter.createCaller({
      db,
      session,
      headers: new Headers(),
    });

    beforeAll(async () => {
      await database.create();
      await connectTestDb(sql);
      const user = (
        id: string,
        extra: Partial<typeof schema.users.$inferInsert> = {},
      ) => ({
        id,
        name: id,
        email: `${id}@company.dk`,
        createdAt: daysAgo(20),
        ...extra,
      });
      await db.insert(schema.users).values([
        user("converted", { attrSource: "Google" }),
        user("active-only", { attrSource: "google" }),
        user("idle", { brand: "timewren" }),
        user("paid-idle"),
        // Still inside the activation window
        user("fresh", { attrSource: "google", createdAt: daysAgo(2) }),
        user("demo", { attrSource: "google", isDemo: true }),
        user("staff", { attrSource: "google", role: "admin" }),
        user("tester", {
          attrSource: "google",
          email: "tester@example.com",
        }),
      ]);
      const everyone = ["converted", "active-only", "fresh", "demo", "staff"];
      for (const userId of [...everyone, "tester"]) {
        await db.insert(schema.timeEntries).values({
          userId,
          date: daysAgo(19),
          hours: "1",
          createdAt: userId === "fresh" ? daysAgo(1) : daysAgo(19),
        });
      }
      for (const [userId, status] of [
        ["converted", "active"],
        ["active-only", "trialing"],
        ["paid-idle", "active"],
        ["demo", "active"],
        ["tester", "active"],
      ]) {
        await db.insert(schema.subscriptions).values({
          userId,
          status,
          billingCycle: "monthly",
          trialEndsAt: daysAgo(-10),
        });
      }
    });

    afterAll(async () => {
      await sql.end();
      await database.drop();
    });

    it("counts each step as a subset of the one before, by source", async () => {
      const funnel = await caller.getAcquisitionFunnel({ months: 3 });
      expect(funnel.totals).toEqual({
        visitors: null,
        signups: 4,
        activated: 2,
        paying: 1,
        payingNotActivated: 1,
      });
      expect(funnel.sources).toEqual([
        {
          source: "google",
          signups: 2,
          activated: 2,
          paying: 1,
          payingNotActivated: 0,
        },
        {
          source: "UNKNOWN",
          signups: 2,
          activated: 0,
          paying: 0,
          payingNotActivated: 1,
        },
      ]);
      expect(funnel.cohorts.reduce((n, c) => n + c.signups, 0)).toBe(4);
    });

    it("counts test accounts only with the filter on, demo and staff never", async () => {
      const { totals } = await caller.getAcquisitionFunnel({
        months: 3,
        includeTestAccounts: true,
      });
      expect(totals).toMatchObject({ signups: 5, activated: 3, paying: 2 });
    });

    it("follows the brand filter", async () => {
      const { totals } = await caller.getAcquisitionFunnel({
        months: 3,
        brand: "timewren",
      });
      expect(totals).toMatchObject({ signups: 1, activated: 0 });
    });

    it("marks only months where trials can still run", async () => {
      const { cohorts } = await caller.getAcquisitionFunnel({ months: 12 });
      expect(cohorts[0].maturing).toBe(true);
      expect(cohorts.at(-1)?.maturing).toBe(false);
    });

    it("adds Umami visitors, and keeps the funnel when Umami fails", async () => {
      umami.sites = ["site"];
      const funnel = await caller.getAcquisitionFunnel({ months: 3 });
      // The months split the total period between them
      const perMonth = funnel.cohorts.map((c) => c.visitors ?? 0);
      expect(perMonth).toHaveLength(3);
      expect(Math.min(...perMonth)).toBeGreaterThan(0);
      expect(perMonth.reduce((n, v) => n + v, 0)).toBe(funnel.totals.visitors);

      umami.visitors.mockRejectedValue(new Error("down"));
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const failed = await caller.getAcquisitionFunnel({ months: 3 });
      expect(failed.totals).toMatchObject({ visitors: null, signups: 4 });
      quiet.mockRestore();
    });
  },
);
