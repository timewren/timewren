/**
 * Budget-alerts-cronen mod rigtig, migreret Postgres: en Drizzle-fejl i et
 * enkelt projekt. Drizzle skriver forespørgslens bundne værdier i beskeden
 * ("params: ..."); hverken konsollen eller cron-loggens metadata.errors må få
 * dem med. Projektets id hører til i errors[].id, ikke i teksten.
 *
 * Kører KUN med TT_DB_TESTS=1 og en DATABASE_URL til en kasseret database
 * med repoets schema (se docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { sendProjectBudgetAlert, captureException } = vi.hoisted(() => ({
  sendProjectBudgetAlert: vi.fn(async () => undefined),
  captureException: vi.fn(),
}));
vi.mock("@/lib/email/project-budget", () => ({ sendProjectBudgetAlert }));
vi.mock("@sentry/nextjs", async (orig) => ({
  ...(await orig<typeof import("@sentry/nextjs")>()),
  captureException,
}));

import { copenhagenToday } from "@/lib/time/copenhagen";

const ENABLED = process.env.TT_DB_TESTS === "1";
const SECRET = "dbtest-cron-secret";

describe.skipIf(!ENABLED)(
  "budget-alerts: Drizzle-fejl uden bundne værdier",
  () => {
    let client: postgres.Sql;
    const tag = `ba${Date.now().toString(36)}`;
    const userId = `${tag}_user`;
    // Den genkendelige parameter: står i insert'ens params, når den fejler.
    const projectId = randomUUID();

    beforeAll(async () => {
      process.env.CRON_SECRET = SECRET;
      client = postgres(process.env.DATABASE_URL as string, { max: 1 });

      await client`INSERT INTO "user" (id, email, name, timezone)
      VALUES (${userId}, ${`${tag}@example.invalid`}, 'Budget', 'Europe/Copenhagen')`;
      await client`INSERT INTO projects (id, name, user_id, monthly_budget_hours)
      VALUES (${projectId}, 'Budgetprojekt', ${userId}, 10)`;
      await client`INSERT INTO time_entries (user_id, project_id, hours, date)
      VALUES (${userId}, ${projectId}, 9, ${copenhagenToday(new Date())})`;
      // Advarslen for netop dette projekt fejler i databasen.
      await client.unsafe(`
      CREATE OR REPLACE FUNCTION ${tag}_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.project_id = '${projectId}' THEN
          RAISE EXCEPTION 'dbtest: advarsel blokeret';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER ${tag}_fail BEFORE INSERT ON project_budget_alerts
      FOR EACH ROW EXECUTE FUNCTION ${tag}_fail();
    `);
    });

    afterAll(async () => {
      await client.unsafe(
        `DROP TRIGGER IF EXISTS ${tag}_fail ON project_budget_alerts;
       DROP FUNCTION IF EXISTS ${tag}_fail();`,
      );
      await client`DELETE FROM project_budget_alerts WHERE project_id = ${projectId}`;
      await client`DELETE FROM time_entries WHERE user_id = ${userId}`;
      await client`DELETE FROM projects WHERE id = ${projectId}`;
      await client`DELETE FROM "user" WHERE id = ${userId}`;
      await client`DELETE FROM cron_job_logs WHERE job_name = 'budget-alerts'`;
      await client.end();
    });

    it("logger fejlteksten uden params i konsollen og i metadata.errors", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const { GET } = await import("./route");
      await GET(
        new Request("http://localhost/api/cron/budget-alerts", {
          headers: { authorization: `Bearer ${SECRET}` },
        }) as never,
      );

      const matches = consoleError.mock.calls.filter(
        (args) =>
          args[0] === `[Budget Alerts] Failed for project ${projectId}:`,
      );
      consoleError.mockRestore();
      // Hele argumentlisten: kun præfiks og renset tekst, ingen rå fejl bagefter.
      expect(matches).toHaveLength(1);
      expect(matches[0]).toHaveLength(2);
      const [, text] = matches[0] as unknown[];
      expect(text).toMatch(
        /^Failed query: insert into "project_budget_alerts"/,
      );
      expect(text).not.toContain("params:");
      expect(text).not.toContain(projectId);

      const [log] = await client`SELECT items_failed, metadata
      FROM cron_job_logs WHERE job_name = 'budget-alerts'
      ORDER BY started_at DESC LIMIT 1`;
      expect(log.items_failed).toBeGreaterThanOrEqual(1);
      const errors = (
        log.metadata as { errors: { id: string; error: string }[] }
      ).errors;
      const failure = errors.find((e) => e.id === projectId);
      expect(failure?.error).toBe(text);
      expect(JSON.stringify(errors)).not.toContain("params:");
    });
  },
);
