import { DatabaseSync } from "node:sqlite";
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as full } from "./full/route";
import { GET as pull } from "./pull/route";

vi.mock("@/lib/desktop-auth", () => ({
  authenticateDevice: async () => ({ userId: "me", deviceId: "device" }),
  deviceAuthErrorResponse: () => null,
}));
vi.mock("@/lib/desktop-org", () => ({
  resolveDesktopOrgId: async () => "org",
}));

let restricted: boolean;
let role: string;
let denied: string;
let database: DatabaseSync;

// Execute the routes' actual Drizzle predicates against mixed-tenant fixtures.
vi.mock("@/lib/db", () => ({
  db: {
    query: {
      members: { findFirst: async () => ({ id: "member", role }) },
      employeeProfiles: { findFirst: async () => undefined },
      organizations: {
        findFirst: async () => ({
          metadata: JSON.stringify({ restrictClientAccess: restricted }),
        }),
      },
      memberClientAccess: { findMany: async () => [{ clientId: "allowed" }] },
      rolePermissions: {
        findFirst: async ({ where }: { where: SQL }) => ({
          accessLevel: new PgDialect().sqlToQuery(where).params.includes(denied)
            ? "none"
            : "read",
        }),
      },
    },
    update: () => ({ set: () => ({ where: async () => {} }) }),
    select: () => ({
      from: (table: Table) => ({
        where: (where: SQL) => {
          const name = getTableName(table);
          if (name === "user" || name === "organizations")
            return { limit: async () => [] };
          const query = new PgDialect().sqlToQuery(where);
          const projection =
            name === "desktop_sync_tombstones"
              ? "entity_type as entityType, entity_id as entityId, user_id as userId"
              : "*";
          return database
            .prepare(
              `select ${projection} from ${name} where ${query.sql.replace(/\$\d+/g, "?")}`,
            )
            .all(
              ...query.params.map((v) =>
                typeof v === "boolean" ? Number(v) : String(v),
              ),
            );
        },
      }),
    }),
  },
}));

beforeEach(() => {
  restricted = true;
  role = "member";
  denied = "";
  database = new DatabaseSync(":memory:");
  for (const name of [
    "clients",
    "projects",
    "time_entries",
    "invoices",
    "prepaid_packages",
  ]) {
    database.exec(`create table ${name}(id, organization_id, user_id, client_id, project_id, updated_at default '2026');
      insert into ${name}(id, organization_id,user_id,client_id) values
      ('allowed','org','colleague','allowed'),('blocked','org','me','blocked'),('foreign','other','me','allowed')`);
  }
  database.exec(`insert into time_entries(id,organization_id,user_id,project_id) values ('indirect','org','me','blocked');
    create table invoice_lines(id,invoice_id);
    insert into invoice_lines values ('line','allowed'),('hidden-line','blocked'),('other-line','foreign');
    create table desktop_sync_tombstones(entity_type,entity_id,organization_id,user_id,deleted_at,client_id,client_known);
    insert into desktop_sync_tombstones(entity_type,entity_id,organization_id,user_id,deleted_at) values ('invoice_draft','deleted','org','me','2026'),('client','foreign-delete','other','me','2026')`);
});
afterEach(() => database.close());

describe.each([
  ["full", full],
  ["pull", pull],
] as const)("%s visibility", (path, get) => {
  async function sync() {
    const response = await get(
      new NextRequest(
        `https://localhost/api/desktop/sync/${path}?since=2025-01-01T00:00:00Z`,
      ),
    );
    expect(response.status).toBe(200);
    const { entities } = await response.json();
    return entities.map(
      (e: { type: string; data: { id: string } }) => `${e.type}:${e.data.id}`,
    );
  }
  if (path === "pull") {
    it("checks invoice deletions independently of client grants", async () => {
      restricted = false;
      denied = "invoices";
      expect(await sync()).not.toContain("invoice_draft:deleted");
      denied = "";
      expect(await sync()).toContain("invoice_draft:deleted");
    });

    it("returns allowed and internal deletions but hides unknown, blocked and other users' time", async () => {
      for (const type of [
        "time_entry",
        "project",
        "klippekort",
        "invoice_line",
      ]) {
        database.exec(`insert into desktop_sync_tombstones values
          ('${type}','gone','org','me','2026','allowed',1),
          ('${type}','private','org','me','2026','blocked',1),
          ('${type}','legacy','org','me','2026',null,0)`);
      }
      database.exec(`insert into desktop_sync_tombstones values
        ('time_entry','internal','org','me','2026',null,1),
        ('time_entry','colleague','org','other','2026','allowed',1)`);
      const rows = await sync();
      expect(rows.filter((id: string) => id.endsWith(":gone"))).toEqual([
        "time_entry:gone",
        "project:gone",
        "klippekort:gone",
        "invoice_line:gone",
      ]);
      expect(rows).toContain("time_entry:internal");
      expect(rows.join()).not.toMatch(/private|legacy|colleague/);
    });
  }
  it("omits denied invoices, lines and deletions", async () => {
    denied = "invoices";
    expect(await sync()).toEqual([
      "client:allowed",
      "project:allowed",
      "klippekort:allowed",
    ]);
  });
  it("checks packages independently and includes a colleague's visible invoice", async () => {
    denied = "klippekort";
    expect(await sync()).toEqual([
      "client:allowed",
      "project:allowed",
      "invoice_draft:allowed",
      "invoice_line:line",
    ]);
  });
  it.each(["admin", "owner"])(
    "limits %s to the selected organisation",
    async (r) => {
      role = r;
      if (r === "owner") denied = "invoices";
      const rows = await sync();
      expect(rows).toEqual(
        expect.arrayContaining([
          "invoice_draft:allowed",
          "invoice_draft:blocked",
          "invoice_line:hidden-line",
          "klippekort:allowed",
          "klippekort:blocked",
        ]),
      );
      expect(rows.join()).not.toMatch(/foreign|other-line/);
    },
  );
});
