import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";
import { recordActivation } from "./activation";

describe.skipIf(!process.env.TEST_DATABASE_URL)("local activation days", () => {
  const database = isolatedTestDatabase();
  const pg = testPostgres({ max: 2, database: database.name });
  const db = drizzle(pg, { schema });
  beforeAll(async () => {
    await database.create();
  });
  afterAll(async () => {
    await pg.end();
    await database.drop();
  });
  it("uses creation days, local midnight and inclusive signup offsets, even on concurrent retries", async () => {
    const entries: Record<string, string[]> = {
      copenhagen: ["2026-03-28T22:59Z", "2026-03-28T23:00Z"],
      newYork: ["2026-03-28T22:59Z", "2026-03-28T23:00Z"],
      day6: ["2026-04-02T21:59Z"],
      day7: ["2026-04-02T22:00Z"],
      day14: ["2026-04-10T21:59Z"],
      day15: ["2026-04-10T22:00Z"],
    };
    for (const [id, times] of Object.entries(entries)) {
      await db.insert(schema.users).values({
        id,
        email: `${id}@example.test`,
        name: id,
        timezone: id === "newYork" ? "America/New_York" : null,
        createdAt: new Date("2026-03-26T23:30Z"),
      });
      await db.insert(schema.timeEntries).values(
        times.map((time) => ({
          userId: id,
          createdAt: new Date(time),
          hours: "1",
          date: new Date("2025-01-01"),
        })),
      );
    }
    await Promise.all([recordActivation(db), recordActivation(db)]);
    await recordActivation(db);
    const rows = await db
      .select({
        user: schema.productEvents.userId,
        event: schema.productEvents.event,
      })
      .from(schema.productEvents)
      .orderBy(schema.productEvents.userId);
    expect(rows).toEqual([
      { user: "copenhagen", event: "activation.second_active_day" },
      { user: "day14", event: "activation.active_week_2" },
      { user: "day7", event: "activation.active_week_2" },
    ]);
  });
});
