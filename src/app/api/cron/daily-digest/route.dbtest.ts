/**
 * Daily-digest-cronen mod rigtig, migreret Postgres (Sentry TIMETRACK-22/-23:
 * "Failed query: select ... from tasks"). Kun en database kan afsløre en
 * kolonne, der ikke findes, eller et forkert alias i en underforespørgsel:
 * toSQL()-testene bygger kun SQL'en. Her kører hele ruten med alle sine
 * forespørgsler, og kun selve udsendelsen (push) er skiftet ud.
 *
 * Kører KUN med TT_DB_TESTS=1 og en DATABASE_URL til en kasseret database
 * med repoets schema (se docs/testing/timer-model-tests.md).
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { sendDailyDigestPush, captureException } = vi.hoisted(() => ({
  sendDailyDigestPush: vi.fn(async () => undefined),
  captureException: vi.fn(),
}));
vi.mock("@/lib/notifications/push", async (orig) => ({
  ...(await orig<typeof import("@/lib/notifications/push")>()),
  sendDailyDigestPush,
}));
vi.mock("@sentry/nextjs", async (orig) => ({
  ...(await orig<typeof import("@sentry/nextjs")>()),
  captureException,
}));

import {
  addDaysToDateStr,
  copenhagenDayStart,
  copenhagenToday,
} from "@/lib/time/copenhagen";
import { toUtcSql } from "@/lib/time/db-timestamp";

const ENABLED = process.env.TT_DB_TESTS === "1";
const SECRET = "dbtest-cron-secret";

describe.skipIf(!ENABLED)(
  "daily-digest mod Postgres (TIMETRACK-22/-23)",
  () => {
    let client: postgres.Sql;
    const tag = `dd${Date.now().toString(36)}`;
    const userId = `${tag}_user`;
    const onlyCancelledId = `${tag}_cancelled`;
    const onlyCancelledEndpoint = `https://push.invalid/${tag}-cancelled`;

    beforeAll(async () => {
      process.env.CRON_SECRET = SECRET;
      client = postgres(process.env.DATABASE_URL as string, { max: 1 });

      const now = new Date();
      const todayStr = copenhagenToday(now);
      const today = copenhagenDayStart(todayStr);
      const yesterday = copenhagenDayStart(addDaysToDateStr(todayStr, -1));
      const at = (base: Date, hours: number) =>
        toUtcSql(new Date(base.getTime() + hours * 3_600_000));

      await client`INSERT INTO "user" (id, email, name, timezone)
      VALUES (${userId}, ${`${tag}@example.invalid`}, 'Digest', 'Europe/Copenhagen')`;
      await client`INSERT INTO notification_channels (user_id, channel_type, push_subscription, is_enabled, send_daily_digest)
      VALUES (${userId}, 'browser_push', ${client.json({ endpoint: "https://push.invalid/x", keys: { p256dh: "x", auth: "y" } })}, true, true)`;

      // En annulleret kolonne: notCancelledTask() slår op i task_statuses
      // (det var underforespørgslen, der fejlede i TIMETRACK-23).
      const [cancelled] =
        await client`INSERT INTO task_statuses (user_id, scope, name, color, category)
      VALUES (${userId}, 'general', 'Droppet', '#999999', 'cancelled') RETURNING id`;
      await client`INSERT INTO tasks (user_id, title, status, deadline)
      VALUES (${userId}, 'I dag', 'todo', ${at(today, 12)}::timestamp)`;
      await client`INSERT INTO tasks (user_id, title, status, deadline)
      VALUES (${userId}, 'Forsinket', 'in_progress', ${at(yesterday, -24)}::timestamp)`;
      await client`INSERT INTO tasks (user_id, title, status, updated_at)
      VALUES (${userId}, 'Færdig i går', 'done', ${at(yesterday, 10)}::timestamp)`;
      await client`INSERT INTO tasks (user_id, title, status, status_id, updated_at)
      VALUES (${userId}, 'Annulleret i går', 'done', ${cancelled.id}, ${at(yesterday, 11)}::timestamp)`;
      await client`INSERT INTO time_entries (user_id, hours, date)
      VALUES (${userId}, 2.5, ${addDaysToDateStr(todayStr, -1)})`;

      // En bruger, hvis eneste opgave fra i går er annulleret: uden
      // notCancelledTask() tæller den som færdig, og der går et digest ud.
      await client`INSERT INTO "user" (id, email, name, timezone)
      VALUES (${onlyCancelledId}, ${`${tag}2@example.invalid`}, 'Annulleret', 'Europe/Copenhagen')`;
      await client`INSERT INTO notification_channels (user_id, channel_type, push_subscription, is_enabled, send_daily_digest)
      VALUES (${onlyCancelledId}, 'browser_push', ${client.json({ endpoint: onlyCancelledEndpoint, keys: { p256dh: "x", auth: "y" } })}, true, true)`;
      const [cancelled2] =
        await client`INSERT INTO task_statuses (user_id, scope, name, color, category)
      VALUES (${onlyCancelledId}, 'general', 'Droppet', '#999999', 'cancelled') RETURNING id`;
      await client`INSERT INTO tasks (user_id, title, status, status_id, updated_at)
      VALUES (${onlyCancelledId}, 'Annulleret i går', 'done', ${cancelled2.id}, ${at(yesterday, 11)}::timestamp)`;
    });

    afterAll(async () => {
      for (const id of [userId, onlyCancelledId]) {
        await client`DELETE FROM time_entries WHERE user_id = ${id}`;
        await client`DELETE FROM tasks WHERE user_id = ${id}`;
        await client`DELETE FROM task_statuses WHERE user_id = ${id}`;
        await client`DELETE FROM "user" WHERE id = ${id}`;
      }
      await client`DELETE FROM cron_job_logs WHERE job_name = 'daily-digest'`;
      await client.end();
    });

    it("kører alle forespørgsler uden fejl og sender et digest", async () => {
      const { GET } = await import("./route");
      const res = await GET(
        new Request("http://localhost/api/cron/daily-digest", {
          headers: { authorization: `Bearer ${SECRET}` },
        }) as never,
      );
      const body = await res.json();

      // Andre rækker i den kasserede database tæller med i itemsProcessed,
      // men ingen bruger må fejle.
      expect(body).toMatchObject({ success: true, itemsFailed: 0 });
      expect(captureException).not.toHaveBeenCalled();
      // Én opgave i dag, én forsinket; den annullerede tæller ikke.
      const counts = sendDailyDigestPush.mock.calls.map(
        (call) => (call as unknown[])[1],
      );
      expect(counts).toContainEqual({ taskCount: 1, overdueCount: 1 });
      // En annulleret opgave er ikke "færdig i går": brugeren med kun den
      // har intet at rapportere og får intet digest.
      const endpoints = sendDailyDigestPush.mock.calls.map(
        (call) => ((call as unknown[])[0] as { endpoint: string }).endpoint,
      );
      expect(endpoints).toContain("https://push.invalid/x");
      expect(endpoints).not.toContain(onlyCancelledEndpoint);

      const [log] = await client`SELECT status, items_failed, metadata
      FROM cron_job_logs WHERE job_name = 'daily-digest'
      ORDER BY started_at DESC LIMIT 1`;
      expect(log.status).toBe("success");
      expect(log.items_failed).toBe(0);
    });
  },
);
