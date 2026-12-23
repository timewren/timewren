/**
 * SQL-udgaven af tidsafrunding (`reportRoundedHoursSql`) skal afrunde de hele
 * minutter bag en gemt varighed, som `roundHours`, for alle op til et døgn.
 */

import { eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, projects, timeEntries, users } from "@/lib/db/schema";
import { reportRoundedHoursSql } from "@/lib/reports/query";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const INTERVALS = [5, 6, 10, 15, 30, 60];
const METHODS = ["up", "down", "nearest"] as const;
const ROUND = { up: Math.ceil, down: Math.floor, nearest: Math.round };

describe.skipIf(!enabled)("reportRoundedHoursSql", () => {
  it("afrunder de hele minutter bag gemte varigheder", async () => {
    const acc = await seedAccount();
    const configs = INTERVALS.flatMap((minutes) =>
      METHODS.map((method) => ({ minutes, method })),
    );
    const rows = await db
      .insert(projects)
      .values(
        configs.map((c) => ({
          userId: acc.userId,
          organizationId: acc.orgId,
          name: `${c.method} ${c.minutes}`,
          roundingEnabled: true,
          roundingMinutes: c.minutes,
          roundingMethod: c.method,
        })) as never,
      )
      .returning({ id: projects.id });

    const stored = [
      ...new Set(
        Array.from(
          { length: 1440 },
          (_, i) => Math.round(((i + 1) / 60) * 100) / 100,
        ),
      ),
    ];
    for (const row of rows) {
      await db.insert(timeEntries).values(
        stored.map((hours) => ({
          userId: acc.userId,
          organizationId: acc.orgId,
          projectId: row.id,
          description: "x",
          date: new Date("2026-12-01"),
          hours: hours.toFixed(2),
        })) as never,
      );
    }

    const got = await db
      .select({
        hours: timeEntries.hours,
        projectId: timeEntries.projectId,
        minutes: sql<string>`round(((${reportRoundedHoursSql()}) * 60)::numeric)`,
      })
      .from(timeEntries)
      .innerJoin(projects, eq(timeEntries.projectId, projects.id))
      .leftJoin(clients, eq(projects.clientId, clients.id))
      .innerJoin(users, eq(timeEntries.userId, users.id))
      .where(
        inArray(
          timeEntries.projectId,
          rows.map((r) => r.id),
        ),
      )
      .groupBy(timeEntries.id, projects.id, clients.id, users.id);

    const configOf = new Map(rows.map((r, i) => [r.id, configs[i]]));
    const wrong = got.filter((r) => {
      const config = configOf.get(r.projectId as string);
      const { minutes, method } = config as (typeof configs)[number];
      const whole = Math.round(Number(r.hours) * 60);
      const want = ROUND[method](whole / minutes) * minutes;
      return Number(r.minutes) !== want;
    });
    expect(got).toHaveLength(stored.length * configs.length);
    expect(wrong).toEqual([]);
  });
});
