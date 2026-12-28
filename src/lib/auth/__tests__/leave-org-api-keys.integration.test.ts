/**
 * INTEGRATION (#1306): API-nøgler tilbagekaldes, når medlemskabet ophører,
 * både når medlemmet selv forlader organisationen, og når det fjernes. Kører
 * den rigtige src/lib/auth.ts mod det fulde schema.
 *
 * Kører kun med TEST_DATABASE_URL sat til en kasseret database.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.REQUIRE_EMAIL_VERIFICATION = "false";
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  return { db: undefined as unknown };
});
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const real = h.db as Record<string | symbol, unknown>;
        const value = real[prop];
        return typeof value === "function" ? value.bind(real) : value;
      },
    },
  ),
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/auth/admin-bootstrap", () => ({ bootstrapAdmin: vi.fn() }));
vi.mock("@/lib/billing/auto-seats", () => ({
  resumeSeatsInUse: vi.fn(async () => {}),
  syncSeatsToUsage: vi.fn(async () => {}),
  tryAutoExpandSeats: vi.fn(),
}));

import * as schema from "@/lib/db/schema";

const ORIGIN = "http://localhost:3000";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "API-nøgler når medlemskabet ophører (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 2, database: testDb.name });
    const db = drizzle(pg, { schema });
    h.db = db;
    const password = `pw-${randomBytes(9).toString("hex")}`;
    let ip = 0;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
    });
    afterAll(async () => {
      await pg.end();
      await testDb.drop();
    });

    async function call(path: string, body: unknown, cookie = "") {
      const { auth } = await import("@/lib/auth");
      return auth.handler(
        new Request(`${ORIGIN}/api/auth${path}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            cookie,
            "content-type": "application/json",
            "x-forwarded-for": `10.1.${++ip}.1`,
          },
          body: JSON.stringify(body),
        }),
      );
    }

    async function signUp(name: string) {
      const email = `leave-${randomUUID().slice(0, 8)}-${name}@example.test`;
      const res = await call("/sign-up/email", { email, password, name });
      expect(res.status).toBe(200);
      const { user } = (await res.json()) as { user: { id: string } };
      const cookie = res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      return { id: user.id, cookie };
    }

    async function orgWith(...memberIds: [string, string][]) {
      const organizationId = randomUUID();
      await db.insert(schema.organizations).values({
        id: organizationId,
        name: "Org",
        slug: organizationId,
        createdAt: new Date(),
      });
      await db.insert(schema.members).values(
        memberIds.map(([userId, role]) => ({
          id: randomUUID(),
          organizationId,
          userId,
          role,
          createdAt: new Date(),
        })),
      );
      return organizationId;
    }

    async function addKey(userId: string, organizationId: string) {
      const id = randomUUID();
      await db.insert(schema.apiKeys).values({
        id,
        userId,
        organizationId,
        name: "Test",
        keyHash: randomBytes(32).toString("hex"),
        keyPrefix: "tk_live_test",
      });
      return async () => {
        const [row] = await db
          .select()
          .from(schema.apiKeys)
          .where(eq(schema.apiKeys.id, id));
        return row.isRevoked;
      };
    }

    async function setup() {
      const owner = await signUp("owner");
      const member = await signUp("member");
      const orgId = await orgWith([owner.id, "owner"], [member.id, "admin"]);
      const otherOrgId = await orgWith([member.id, "owner"]);
      return {
        owner,
        member,
        orgId,
        memberKey: await addKey(member.id, orgId),
        otherOrgKey: await addKey(member.id, otherOrgId),
        ownerKey: await addKey(owner.id, orgId),
      };
    }

    it("tilbagekalder kun medlemmets nøgler i den org, det forlader", async () => {
      const s = await setup();
      const res = await call(
        "/organization/leave",
        { organizationId: s.orgId },
        s.member.cookie,
      );
      expect(res.status).toBe(200);
      expect(await s.memberKey()).toBe(true);
      expect(await s.otherOrgKey()).toBe(false);
      expect(await s.ownerKey()).toBe(false);
    });

    it("rører ingen nøgler, når den eneste ejer ikke må forlade", async () => {
      const s = await setup();
      const res = await call(
        "/organization/leave",
        { organizationId: s.orgId },
        s.owner.cookie,
      );
      expect(res.status).toBe(400);
      expect(await s.ownerKey()).toBe(false);
    });

    it("tilbagekalder nøglerne, når en ejer fjerner medlemmet", async () => {
      const s = await setup();
      const [row] = await db
        .select({ id: schema.members.id })
        .from(schema.members)
        .where(
          and(
            eq(schema.members.organizationId, s.orgId),
            eq(schema.members.userId, s.member.id),
          ),
        );
      const res = await call(
        "/organization/remove-member",
        { memberIdOrEmail: row.id, organizationId: s.orgId },
        s.owner.cookie,
      );
      expect(res.status).toBe(200);
      expect(await s.memberKey()).toBe(true);
      expect(await s.otherOrgKey()).toBe(false);
    });
  },
);
