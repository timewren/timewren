import { type SQL, sql } from "drizzle-orm";
import type { db } from "@/lib/db";

// Both timestamps are stored as UTC without a zone. Use creation time, not
// the editable work date: importing a month of work is one day of activity.
// Validate zones in one join so a stale preference cannot abort the batch.
export function activationMilestones(filter: SQL = sql`true`) {
  return sql`
    WITH activity AS (
      SELECT te.user_id, te.created_at,
        (te.created_at AT TIME ZONE 'UTC' AT TIME ZONE coalesce(tz.name, 'Europe/Copenhagen'))::date AS local_day,
        ("user"."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE coalesce(tz.name, 'Europe/Copenhagen'))::date AS signup_day
      FROM time_entries te
      JOIN "user" ON "user".id = te.user_id
      LEFT JOIN pg_timezone_names tz ON tz.name = "user".timezone
      WHERE ${filter}
    ), days AS (
      SELECT user_id, min(created_at) AS first_at, local_day - signup_day AS day_offset,
        row_number() OVER (PARTITION BY user_id ORDER BY local_day) AS active_day
      FROM activity GROUP BY user_id, local_day, signup_day
    )
    SELECT user_id,
      min(first_at) FILTER (WHERE active_day = 2) AS second_day,
      min(first_at) FILTER (WHERE day_offset BETWEEN 7 AND 14) AS week_two
    FROM days GROUP BY user_id
  `;
}

// Use the actual milestone timestamp even on the first run or after downtime.
// The partial unique index makes overlapping cron runs safe.
export function recordActivation(database: Pick<typeof db, "execute">) {
  return database.execute(sql`
    INSERT INTO product_events (user_id, event, source, created_at)
    SELECT user_id, milestone.event, 'cron', milestone.at
    FROM (${activationMilestones()}) AS activity
    CROSS JOIN LATERAL (VALUES
      ('activation.second_active_day', activity.second_day),
      ('activation.active_week_2', activity.week_two)
    ) AS milestone(event, at)
    WHERE milestone.at IS NOT NULL
    ON CONFLICT DO NOTHING
  `);
}
