/**
 * Employees with more than one open check-in, made by two check-ins at once
 * before #1723. Checking out of each of them would count the same time twice.
 * An employee who has checked out of one has the other left, and still looks
 * checked in. Those are counted but never changed: the employee may have
 * forgotten it, or be at work on it now, and the data is the same.
 * Used by scripts/close-double-check-ins.ts
 * (docs/runbooks/double-check-ins.md).
 *
 * Nothing here calls anything but the database. Ids only leave through
 * `save`, never in the message of a StoppedError.
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";
import { lockCheckIn } from "./check-in-lock";

type Database = PostgresJsDatabase<typeof schema>;

const { checkIns } = schema;

/** Two check-ins at once are moments apart. More than this is something else. */
const MAX_APART_MS = 60_000;

/** The message is safe to print: it has no ids, names or times. */
export class StoppedError extends Error {}

/** One employee: the check-in left open, and the ones that were closed. */
export interface ClosedCheckIns {
  kept: string;
  closed: string[];
}

export interface DoubleCheckInCounts {
  /** Without those in `checkedOutOfOne`. */
  employees: number;
  /** What `closeDoubleCheckIns` closes. */
  extraCheckIns: number;
  /** Never changed by `closeDoubleCheckIns`. */
  checkedOutOfOne: number;
  /** Of all of them. */
  olderThanADay: number;
  /** `closeDoubleCheckIns` changes nothing while there are any of these. */
  unclear: number;
}

/** People check in and out meanwhile, so give up instead of holding on. */
async function limitWaiting(tx: Database) {
  await tx.execute(
    sql`SELECT set_config('lock_timeout', '3s', true),
               set_config('statement_timeout', '15s', true),
               set_config('idle_in_transaction_session_timeout', '15s', true)`,
  );
  // Everything together. PostgreSQL 16 and earlier do not have it.
  await tx.execute(
    sql`SELECT set_config(name, '60s', true) FROM pg_settings
        WHERE name = 'transaction_timeout'`,
  );
}

const maxApart = sql.raw(`interval '${MAX_APART_MS} milliseconds'`);

/**
 * One row for each employee with more than one open check-in, or with one
 * whose twin is closed. A twin started at the same time and was still open when
 * the other started: checking in again after a check-out is not double. The
 * ones closed by `closeDoubleCheckIns` have no hours and are not twins.
 */
const affected = sql`
  SELECT o.organization_id,
         o.user_id,
         count(*) AS n,
         max(o.checked_in_at) AS newest,
         string_agg(o.id::text, ',' ORDER BY o.checked_in_at, o.id) AS open_ids,
         bool_or(o.has_closed_twin) AS checked_out_of_one,
         NOT bool_or(o.has_closed_twin)
           AND (max(o.checked_in_at) - min(o.checked_in_at) > ${maxApart}
             OR bool_or(o.time_entry_id IS NOT NULL)) AS unclear
  FROM (
    SELECT a.*,
           EXISTS (
             SELECT 1
             FROM check_ins c
             WHERE c.user_id = a.user_id
               AND c.organization_id = a.organization_id
               AND c.checked_out_at > c.checked_in_at
               AND c.checked_out_at > a.checked_in_at
               AND c.checked_in_at BETWEEN a.checked_in_at - ${maxApart}
                                       AND a.checked_in_at + ${maxApart}
           ) AS has_closed_twin
    FROM check_ins a
    WHERE a.checked_out_at IS NULL
  ) o
  GROUP BY o.organization_id, o.user_id
  HAVING count(*) > 1 OR bool_or(o.has_closed_twin)`;

/** The ones it can be known from the data what to do with. */
const fullyOpen = sql`
  SELECT organization_id, user_id, open_ids, unclear
  FROM (${affected}) d
  WHERE NOT checked_out_of_one
  ORDER BY organization_id, user_id`;

type FullyOpen = {
  organization_id: string;
  user_id: string;
  /** Oldest first. */
  open_ids: string;
  unclear: boolean;
};

export function countDoubleCheckIns(
  db: Database,
): Promise<DoubleCheckInCounts> {
  return db.transaction(
    async (tx) => {
      await limitWaiting(tx);
      const [row] = await tx.execute<{
        employees: string;
        extra_check_ins: string;
        checked_out_of_one: string;
        older_than_a_day: string;
        unclear: string;
      }>(sql`
        SELECT count(*) FILTER (WHERE NOT checked_out_of_one) AS employees,
               coalesce(sum(n - 1) FILTER (WHERE NOT checked_out_of_one), 0) AS extra_check_ins,
               count(*) FILTER (WHERE checked_out_of_one) AS checked_out_of_one,
               count(*) FILTER (WHERE newest < now() - interval '1 day') AS older_than_a_day,
               count(*) FILTER (WHERE unclear) AS unclear
        FROM (${affected}) d
      `);
      return {
        employees: Number(row.employees),
        extraCheckIns: Number(row.extra_check_ins),
        checkedOutOfOne: Number(row.checked_out_of_one),
        olderThanADay: Number(row.older_than_a_day),
        unclear: Number(row.unclear),
      };
    },
    { accessMode: "read only" },
  );
}

/**
 * Keeps the oldest open check-in of each employee and closes the others at
 * the time they started, so they have no hours and no time entry. Employees who
 * have checked out of one are skipped. All the others or none. `save` gets what
 * is needed to undo it, before it is committed: if it fails, nothing is
 * changed. It is not called when there is nothing to do.
 */
export function closeDoubleCheckIns(
  db: Database,
  save: (closed: ClosedCheckIns[]) => Promise<void>,
): Promise<{ closed: number }> {
  return db.transaction(async (tx) => {
    await limitWaiting(tx);
    const found = await tx.execute<FullyOpen>(fullyOpen);
    if (found.length === 0) return { closed: 0 };
    const employees = found.map((row) => ({
      orgId: row.organization_id,
      userId: row.user_id,
    }));
    for (const employee of employees) await lockCheckIn(tx, employee);
    // A check-out takes the rows of an employee in the same order, newest
    // first, so the two cannot wait for each other.
    const locked = await tx
      .select({ id: checkIns.id })
      .from(checkIns)
      .where(
        and(
          isNull(checkIns.checkedOutAt),
          or(
            ...employees.map(({ orgId, userId }) =>
              and(
                eq(checkIns.organizationId, orgId),
                eq(checkIns.userId, userId),
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(checkIns.checkedInAt), desc(checkIns.id))
      .for("update");
    const lockedIds = new Set(locked.map((row) => row.id));

    // Read again under the locks: some may have checked out while this waited.
    const saved: ClosedCheckIns[] = [];
    let unclear = 0;
    for (const row of await tx.execute<FullyOpen>(fullyOpen)) {
      const open = row.open_ids.split(",");
      // Double since the first look, so not locked: left for the next run
      if (!open.every((id) => lockedIds.has(id))) continue;
      if (row.unclear) {
        unclear++;
        continue;
      }
      const [kept, ...closed] = open;
      saved.push({ kept, closed });
    }
    if (unclear > 0) {
      throw new StoppedError(
        `Nothing was changed. Employees to look at by hand first: ${unclear}. Their open check-ins are more than a minute apart, or one of them already has a time entry.`,
      );
    }
    if (saved.length === 0) return { closed: 0 };

    const ids = saved.flatMap((employee) => employee.closed);
    const closed = await tx
      .update(checkIns)
      .set({ checkedOutAt: sql`${checkIns.checkedInAt}` })
      .where(and(inArray(checkIns.id, ids), isNull(checkIns.checkedOutAt)))
      .returning({ id: checkIns.id });
    if (closed.length !== ids.length) {
      throw new StoppedError(
        "Nothing was changed. The number of closed check-ins was not the expected one.",
      );
    }
    await save(saved);
    return { closed: closed.length };
  });
}

/**
 * Opens check-ins closed by `closeDoubleCheckIns` again, but only untouched
 * ones: still closed at the time they started, without a time entry, and with
 * the employee still checked in on the one that was kept.
 */
export function reopenCheckIns(
  db: Database,
  saved: ClosedCheckIns[],
): Promise<{ reopened: number; left: number }> {
  return db.transaction(async (tx) => {
    await limitWaiting(tx);
    const kept = saved.map((employee) => employee.kept);
    const employees = await tx
      .selectDistinct({
        orgId: checkIns.organizationId,
        userId: checkIns.userId,
      })
      .from(checkIns)
      .where(inArray(checkIns.id, kept))
      .orderBy(checkIns.organizationId, checkIns.userId);
    for (const employee of employees) await lockCheckIn(tx, employee);

    const stillOpen = await tx
      .select({ id: checkIns.id })
      .from(checkIns)
      .where(and(inArray(checkIns.id, kept), isNull(checkIns.checkedOutAt)))
      .orderBy(desc(checkIns.checkedInAt), desc(checkIns.id))
      .for("update");
    const openIds = new Set(stillOpen.map((row) => row.id));
    const ids = saved
      .filter((employee) => openIds.has(employee.kept))
      .flatMap((employee) => employee.closed);
    const reopened =
      ids.length === 0
        ? []
        : await tx
            .update(checkIns)
            .set({ checkedOutAt: null })
            .where(
              and(
                inArray(checkIns.id, ids),
                eq(checkIns.checkedOutAt, checkIns.checkedInAt),
                isNull(checkIns.timeEntryId),
              ),
            )
            .returning({ id: checkIns.id });
    const total = saved.reduce((sum, { closed }) => sum + closed.length, 0);
    return { reopened: reopened.length, left: total - reopened.length };
  });
}
