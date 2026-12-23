import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

const userId = "desktop-owner";
const deviceId = "desktop-device";
const testDb = isolatedTestDatabase();
const pg = testPostgres({ database: testDb.name, max: 2 });
const db = drizzle(pg, { schema });

vi.mock("@/lib/db", () => ({
  get db() {
    return db;
  },
}));
vi.mock("@/lib/desktop-auth", () => ({
  authenticateDevice: async () => ({ userId, deviceId }),
}));
vi.mock("@/lib/desktop-org", () => ({ resolveDesktopOrgId: async () => "A" }));
vi.mock("@/lib/desktop-rate-limit", () => ({
  getClientIp: () => "test",
  checkRateLimit: () => true,
}));
vi.mock("@/lib/realtime", () => ({ publishDataChanged: vi.fn() }));
vi.mock("@/lib/telemetry/track", () => ({ trackEvent: vi.fn() }));

import { POST } from "./route";

async function seed(organizationId: string) {
  const owner = { userId, organizationId };
  await db
    .insert(schema.organizations)
    .values({ id: organizationId, name: organizationId, slug: organizationId });
  await db
    .insert(schema.members)
    .values({ ...owner, id: organizationId, role: "owner" });
  const [client] = await db
    .insert(schema.clients)
    .values({ ...owner, name: organizationId })
    .returning();
  const [entry] = await db
    .insert(schema.timeEntries)
    .values({ ...owner, clientId: client.id, hours: "1", date: new Date() })
    .returning();
  const [pkg] = await db
    .insert(schema.prepaidPackages)
    .values({
      ...owner,
      clientId: client.id,
      name: "Hours",
      totalHours: "2",
      remainingHours: "2",
      hourlyRate: "50",
      totalValue: "100",
      purchaseDate: new Date(),
    })
    .returning();
  return { client: client.id, time_entry: entry.id, klippekort: pkg.id };
}

async function pushDeletes(ids: Awaited<ReturnType<typeof seed>>) {
  const entities = Object.entries(ids).map(([type, id]) => ({
    type,
    action: "delete",
    data: { id },
  }));
  const response = await POST(
    new Request("http://localhost/api/desktop/sync/push", {
      method: "POST",
      body: JSON.stringify({ entities }),
    }),
  );
  expect(response.status).toBe(200);
  return response.json();
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "desktop push deletion scope",
  () => {
    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
      await db
        .insert(schema.users)
        // Admin: sletning af kunder og kort kræver ellers et abonnement
        .values({
          id: userId,
          name: "Owner",
          email: "owner@example.test",
          role: "admin",
        });
      await db
        .insert(schema.desktopDevices)
        .values({ id: deviceId, userId, machineId: deviceId });
    });
    afterAll(async () => {
      await pg.end();
      await testDb.drop();
    });

    it("only deletes and records notices in the device organisation for the same owner", async () => {
      const a = await seed("A");
      const b = await seed("B");
      const rows = async () => ({
        clients: await db
          .select({
            id: schema.clients.id,
            archived: schema.clients.isArchived,
          })
          .from(schema.clients)
          .orderBy(schema.clients.organizationId),
        packages: await db
          .select({
            id: schema.prepaidPackages.id,
            archived: schema.prepaidPackages.isArchived,
          })
          .from(schema.prepaidPackages)
          .orderBy(schema.prepaidPackages.organizationId),
        entries: await db
          .select({ id: schema.timeEntries.id })
          .from(schema.timeEntries)
          .orderBy(schema.timeEntries.organizationId),
      });
      const notices = () => db.select().from(schema.desktopSyncTombstones);
      const rejected = await pushDeletes(b);
      expect(await rows()).toEqual({
        clients: [a, b].map((row) => ({ id: row.client, archived: false })),
        packages: [a, b].map((row) => ({
          id: row.klippekort,
          archived: false,
        })),
        entries: [a, b].map((row) => ({ id: row.time_entry })),
      });
      expect(await notices()).toEqual([]);
      expect(rejected.accepted).toEqual([]);
      expect(rejected.errors).toHaveLength(3);

      const allowed = await pushDeletes(a);
      expect(allowed.errors).toEqual([]);
      expect(allowed.accepted).toHaveLength(3);
      expect(await rows()).toEqual({
        clients: [
          { id: a.client, archived: true },
          { id: b.client, archived: false },
        ],
        packages: [
          { id: a.klippekort, archived: true },
          { id: b.klippekort, archived: false },
        ],
        entries: [{ id: b.time_entry }],
      });
      const recorded = await notices();
      expect(recorded).toHaveLength(3);
      for (const [entityType, entityId] of Object.entries(a)) {
        expect(recorded).toContainEqual(
          expect.objectContaining({
            entityType,
            entityId,
            userId,
            organizationId: "A",
            clientId: a.client,
            clientKnown: true,
          }),
        );
      }
    });
  },
);
