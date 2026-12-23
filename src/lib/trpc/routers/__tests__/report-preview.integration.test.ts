/**
 * INTEGRATION: rapportens to visninger mod det fulde schema. "preview" (web)
 * har de samme tal som "full" (REST og enhedernes apps), men kun de poster,
 * siden viser. Kører kun med TEST_DATABASE_URL sat.
 */
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

const fixture = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return fixture.db;
  },
}));
vi.mock("@/lib/telemetry/track", () => ({ trackEvent: vi.fn() }));

import { reportsRouter } from "../reports";

describe.skipIf(!process.env.TEST_DATABASE_URL)("report views", () => {
  const database = isolatedTestDatabase();
  const pg = testPostgres({ database: database.name });
  const db = drizzle(pg, { schema });
  fixture.db = db;
  const userId = randomUUID();
  const orgId = randomUUID();
  const own = { userId, organizationId: orgId };
  const caller = reportsRouter.createCaller({
    db,
    headers: new Headers(),
    session: { user: { id: userId }, activeOrganizationId: orgId },
  } as never);
  const input = {
    config: {
      filters: {
        dateRange: "custom" as const,
        customStart: "2026-03-01",
        customEnd: "2026-05-31",
      },
      grouping: "client" as const,
      columns: ["date" as const, "hours" as const],
      branding: { showPauses: true },
      rounding: "useUserSetting" as const,
    },
  };

  beforeAll(async () => {
    await database.create();
    await db.insert(schema.users).values({
      id: userId,
      name: "Ejer",
      email: `${userId}@example.test`,
      emailVerified: true,
    });
    await db
      .insert(schema.organizations)
      .values({ id: orgId, name: "Org", slug: orgId });
    await db
      .insert(schema.members)
      .values({ ...own, id: randomUUID(), role: "owner" });
    const [direct, viaProject] = await db
      .insert(schema.clients)
      .values([
        { ...own, name: "Direkte", defaultBillable: false },
        {
          ...own,
          name: "Via projekt",
          roundingEnabled: true,
          roundingMinutes: 30,
          roundingMethod: "up",
        },
      ])
      .returning();
    const [project] = await db
      .insert(schema.projects)
      .values({
        ...own,
        clientId: viaProject.id,
        name: "Site",
        monthlyBudgetHours: "10",
      })
      .returning();
    const [pack] = await db
      .insert(schema.prepaidPackages)
      .values({
        ...own,
        clientId: viaProject.id,
        name: "Klip",
        totalHours: "10",
        remainingHours: "9",
        hourlyRate: "500",
        totalValue: "5000",
        purchaseDate: new Date("2026-03-01"),
      })
      .returning();
    const [tag] = await db
      .insert(schema.tags)
      .values({ ...own, name: "Haster" })
      .returning();
    const entries = await db
      .insert(schema.timeEntries)
      .values(
        Array.from({ length: 120 }, (_, i) => ({
          ...own,
          // 60 dage med to poster hver, den ene kl. 23.30 UTC dagen før.
          date: new Date(
            Date.UTC(2026, 2, 2 + Math.floor(i / 2), i % 2 ? 9 : -0.5),
          ),
          hours: "1.10",
          billableRate: "800",
          description: `Post ${i}`,
          ...(i % 2
            ? { projectId: project.id }
            : { clientId: direct.id, isBillable: true }),
          ...(i === 1 ? { prepaidPackageId: pack.id, isPrepaid: true } : {}),
        })),
      )
      .returning();
    await db
      .insert(schema.timeEntryTags)
      .values({ entryId: entries[1].id, tagId: tag.id });
  });
  afterAll(async () => {
    await pg.end();
    await database.drop();
  });

  it("full is unchanged: every entry, also in the groups", async () => {
    const full = await caller.getReportData(input);
    expect(Object.keys(full).sort()).toEqual([
      "aggregates",
      "entries",
      "period",
    ]);
    expect(full.entries).toHaveLength(120);
    expect(full.aggregates.groups.map((g) => g.entries.length)).toEqual([
      60, 60,
    ]);
    // Kundens afrunding (30 min op) gælder også, når kunden er projektets.
    const tagged = full.entries.find((e) => e.tags.length > 0);
    expect(tagged).toMatchObject({
      description: "Post 1",
      hours: "1.10",
      _rounded: 1.5,
      _value: 1200,
      client: { name: "Via projekt" },
      clientDefaultBillable: true,
      project: {
        name: "Site",
        client: { name: "Via projekt" },
        monthlyBudgetHours: 10,
      },
      prepaidPackage: { name: "Klip" },
      tags: [{ name: "Haster" }],
      member: { name: "Ejer" },
      isPrepaid: true,
    });
    expect(full.entries.find((e) => e.description === "Post 0")).toMatchObject({
      client: { name: "Direkte" },
      clientDefaultBillable: false,
      project: null,
      _rounded: 1.1,
    });
  });

  it("preview has the same figures and only the entries the page shows", async () => {
    const full = await caller.getReportData(input);
    const preview = await caller.getReportData({ ...input, view: "preview" });
    expect(preview.entries).toEqual(full.entries.slice(0, 100));
    expect(preview.period).toEqual(full.period);
    expect(preview.aggregates.summary).toEqual(full.aggregates.summary);
    expect(preview.aggregates.pauses).toEqual(full.aggregates.pauses);
    expect(preview.aggregates.groups).toEqual(
      full.aggregates.groups.map((g) => ({ ...g, entries: [] })),
    );
    // 2. marts til 30. april, talt i dansk tid.
    expect(preview.activeDays).toBe(60);
  });
});
