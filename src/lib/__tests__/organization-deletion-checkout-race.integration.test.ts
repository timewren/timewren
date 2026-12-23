import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withTimewrenCheckoutLock } from "@/lib/billing/timewren-checkout";
import * as schema from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

// Kapløbet fra review: et første checkout holder org'ens checkout-lås,
// opretter Stripe-kunden og gemmer kunde-id'et i sin transaktion
// (createCheckoutLocked's finally). En samtidig sletning af organisationen
// skal vente, læse DET id efter låsen og udløbe netop den åbne session efter
// commit. Læste sletningen id'erne før låsen, var kundelisten tom, og
// sessionen kunne betales efter sletningen.

const mocks = vi.hoisted(() => ({
  events: [] as string[],
  orgExistsAtExpire: [] as boolean[],
  orgExists: async (): Promise<boolean> => true,
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    customers: {
      // Søgningen halter efter en ny kunde: finder intet.
      search: async () => ({ data: [] }),
    },
    checkout: {
      sessions: {
        list: async ({ customer }: { customer: string }) => {
          mocks.events.push(`list:${customer}`);
          return customer === "cus_first"
            ? {
                data: [
                  {
                    id: "cs_first",
                    metadata: { brand: "timewren", organizationId: "doomed" },
                  },
                ],
              }
            : { data: [] };
        },
        expire: async (id: string) => {
          mocks.orgExistsAtExpire.push(await mocks.orgExists());
          mocks.events.push(`expire:${id}`);
          return {};
        },
        retrieve: async () => ({ status: "open" }),
      },
    },
    subscriptions: {
      list: async () => ({ data: [] }),
      retrieve: async () => ({ status: "canceled" }),
      cancel: async () => ({}),
    },
  }),
}));
vi.mock("@/lib/storage/user-uploads", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage/user-uploads")>()),
  collectUserStorageKeys: vi.fn(async () => []),
  purgeStorageKeys: vi.fn(async () => 0),
}));
vi.mock("@/lib/alunta", () => ({ alunta: { subscriptions: {} } }));

const { deleteOrganizationCompletely } = await import(
  "@/lib/organization-deletion"
);

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "deleteOrganizationCompletely: første checkout under sletning (integration)",
  () => {
    const database = isolatedTestDatabase();
    const sql = testPostgres({ max: 4, database: database.name });
    const db = drizzle(sql, { schema });

    beforeAll(async () => {
      await database.create();
      await connectTestDb(sql);
      await db
        .insert(schema.users)
        .values({ id: "owner", name: "owner", email: "owner@example.test" });
      await db
        .insert(schema.organizations)
        .values({ id: "doomed", name: "Doomed ApS", slug: "doomed" });
      await db.insert(schema.members).values({
        id: "m1",
        organizationId: "doomed",
        userId: "owner",
        role: "owner",
      });
      // Prøveperioden: abonnementsrækken findes, men uden Stripe-kunde.
      await db.insert(schema.subscriptions).values({
        userId: "owner",
        organizationId: "doomed",
        billingCycle: "monthly",
        status: "trialing",
        trialEndsAt: new Date(Date.now() + 86_400_000),
      });
      mocks.orgExists = async () =>
        (
          await db.query.organizations.findMany({
            where: eq(schema.organizations.id, "doomed"),
            columns: { id: true },
          })
        ).length > 0;
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterAll(async () => {
      await sql.end();
      await database.drop();
    });

    it("venter på checkout'et, læser det nye kunde-id og udløber dets session efter commit", async () => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const checkout = withTimewrenCheckoutLock(db, "doomed", async (tx) => {
        entered.resolve();
        await release.promise;
        // Som createCheckoutLocked: kunde-id'et gemmes i låsens transaktion.
        await tx
          .update(schema.subscriptions)
          .set({ stripeCustomerId: "cus_first" })
          .where(eq(schema.subscriptions.organizationId, "doomed"));
        mocks.events.push("checkout-commit");
      });
      let deletion: Promise<unknown> | undefined;
      try {
        await entered.promise;
        deletion = deleteOrganizationCompletely(db, {
          organizationId: "doomed",
          userId: "owner",
          confirmName: "Doomed ApS",
        });
        await new Promise((r) => setTimeout(r, 300));
        // Sletningen venter på låsen: intet slettet, Stripe ikke kaldt.
        expect(mocks.events).toEqual([]);
        expect(await mocks.orgExists()).toBe(true);
      } finally {
        release.resolve();
        await checkout;
      }
      await expect(deletion).resolves.toEqual({ outcome: "deleted" });
      expect(mocks.events).toEqual([
        "checkout-commit",
        "list:cus_first",
        "expire:cs_first",
      ]);
      // Udløbet sker efter sletningens commit.
      expect(mocks.orgExistsAtExpire).toEqual([false]);
    }, 15_000);
  },
);
