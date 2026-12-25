/**
 * INTEGRATION: `loadUnbilledByClient` deler timerne pr. post, så en kunde kan
 * have timer både med og uden værdi.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`).
 */
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";
import { loadUnbilledByClient } from "./unbilled";

describe.skipIf(!process.env.TEST_DATABASE_URL)("loadUnbilledByClient", () => {
  const testDb = isolatedTestDatabase();
  const pg = testPostgres({ max: 2, database: testDb.name });
  const db = drizzle(pg, { schema });
  const userId = "unbilled-split";
  const mixed = randomUUID();
  const without = randomUUID();

  beforeAll(async () => {
    await testDb.create();
    await connectTestDb(pg);
    await db
      .insert(schema.users)
      .values({ id: userId, name: "Test", email: "test@example.com" });
    await db.insert(schema.clients).values([
      { id: mixed, userId, name: "Både og" },
      { id: without, userId, name: "Uden timepris" },
    ]);
    const entry = (clientId: string, hours: string, rate: string | null) => ({
      userId,
      clientId,
      hours,
      billableRate: rate,
      description: "Arbejde",
      date: new Date("2027-01-04T00:00:00Z"),
    });
    await db
      .insert(schema.timeEntries)
      .values([
        entry(mixed, "2.50", "800"),
        entry(mixed, "1.25", null),
        entry(mixed, "0.75", "0"),
        entry(without, "13.28", null),
      ]);
  });
  afterAll(async () => {
    await pg.end();
    await testDb.drop();
  });

  it("opgør timer uden værdi pr. post", async () => {
    const rows = await loadUnbilledByClient(db, { userId });
    expect(rows).toEqual([
      {
        clientId: mixed,
        clientName: "Både og",
        hours: 4.5,
        hoursWithoutValue: 2,
        value: 2000,
        entryCount: 3,
      },
      {
        clientId: without,
        clientName: "Uden timepris",
        hours: 13.28,
        hoursWithoutValue: 13.28,
        value: 0,
        entryCount: 1,
      },
    ]);
  });
});
