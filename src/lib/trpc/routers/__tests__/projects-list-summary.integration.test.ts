/**
 * INTEGRATION: `projects.list` i den korte visning (web) og den fulde (REST,
 * MCP, extension og apps). Kører kun med TEST_DATABASE_URL sat.
 */
import { randomUUID } from "node:crypto";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { PROJECT_LIST_SUMMARY_COLUMNS } from "@/lib/projects/list-summary";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

const fixture = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return fixture.db;
  },
}));

import { projectsRouter } from "../projects";

const keys = (o: object) => Object.keys(o).sort();

describe.skipIf(!process.env.TEST_DATABASE_URL)("projects.list views", () => {
  const database = isolatedTestDatabase();
  const pg = testPostgres({ database: database.name });
  const db = drizzle(pg, { schema });
  fixture.db = db;
  const orgId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const caller = (userId: string) =>
    projectsRouter.createCaller({
      db,
      headers: new Headers(),
      session: { user: { id: userId }, activeOrganizationId: orgId },
    } as never);

  beforeAll(async () => {
    await database.create();
    await db.insert(schema.users).values(
      [ownerId, memberId].map((id) => ({
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
      })),
    );
    await db.insert(schema.organizations).values({
      id: orgId,
      name: "Org",
      slug: orgId,
      metadata: JSON.stringify({ restrictClientAccess: true }),
    });
    await db.insert(schema.members).values([
      { id: "o", organizationId: orgId, userId: ownerId, role: "owner" },
      { id: "m", organizationId: orgId, userId: memberId, role: "member" },
    ]);
    const own = { userId: ownerId, organizationId: orgId };
    const [open, closed] = await db
      .insert(schema.clients)
      .values([
        { ...own, name: "Åben" },
        { ...own, name: "Lukket" },
      ])
      .returning();
    await db
      .insert(schema.memberClientAccess)
      .values({ organizationId: orgId, memberId: "m", clientId: open.id });
    await db.insert(schema.projects).values([
      { ...own, name: "Ørsted", clientId: open.id },
      { ...own, name: "alfa", clientId: closed.id },
      { ...own, name: "Internt" },
    ]);
  });
  afterAll(async () => {
    await pg.end();
    await database.drop();
  });

  it("sends every column without a view, as REST and the apps expect", async () => {
    const list = await caller(ownerId).list();
    const withClient = list.find((p) => p.client);
    expect(keys(withClient ?? {})).toEqual(
      [...keys(getTableColumns(schema.projects)), "client"].sort(),
    );
    expect(keys(withClient?.client ?? {})).toEqual(
      keys(getTableColumns(schema.clients)),
    );
  });

  it("sends only the summary columns, in the same order", async () => {
    const full = await caller(ownerId).list();
    const summary = await caller(ownerId).list({ view: "summary" });
    expect(summary.map((p) => p.name)).toEqual(full.map((p) => p.name));
    expect(summary).toHaveLength(3);
    for (const [i, project] of summary.entries()) {
      const { client, ...own } = project;
      expect(keys(own)).toEqual(keys(PROJECT_LIST_SUMMARY_COLUMNS.project));
      expect(full[i]).toMatchObject(own);
      if (client) {
        expect(keys(client)).toEqual(keys(PROJECT_LIST_SUMMARY_COLUMNS.client));
        expect(full[i].client).toMatchObject(client);
      } else expect(full[i].client).toBeNull();
    }
  });

  it("applies the member's client access in both views", async () => {
    const names = async (view: "full" | "summary") =>
      (await caller(memberId).list({ view })).map((p) => p.name);
    expect(await names("summary")).toEqual(["Internt", "Ørsted"]);
    expect(await names("full")).toEqual(["Internt", "Ørsted"]);
  });
});
