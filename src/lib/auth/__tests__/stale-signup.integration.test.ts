import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";
import { removeStaleOtherBrandSignup } from "../stale-signup";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "day-two signup preferences",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ database: testDb.name });
    const db = drizzle(pg, { schema });

    beforeAll(async () => {
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      await testDb.create();
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await pg.end();
      await testDb.drop();
    });

    it.each(["default", "opt-out", "edited", "sent"])(
      "checks %s preferences before replacement",
      async (id) => {
        const email = `${id}@example.test`;
        await db
          .insert(schema.users)
          .values({ id, email, name: "Test", brand: "timewren" });
        await db.insert(schema.emailPreferences).values({
          userId: id,
          endOfDayEnabled: id === "opt-out" ? false : null,
        });
        if (id === "edited")
          await pg`UPDATE email_preferences SET drip_emails = false,
        updated_at = created_at + interval '1 second' WHERE user_id = ${id}`;
        if (id === "sent")
          await pg`UPDATE email_preferences SET last_inactivity_email_sent_at = now() WHERE user_id = ${id}`;

        expect(await removeStaleOtherBrandSignup(db, email, "timetrack")).toBe(
          id === "default",
        );
        const rows = await pg`SELECT id FROM "user" WHERE id = ${id}`;
        expect(rows).toHaveLength(id === "default" ? 0 : 1);
      },
    );
  },
);
