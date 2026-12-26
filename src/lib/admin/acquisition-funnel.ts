import { type SQL, sql } from "drizzle-orm";
import { subscriptions, users } from "@/lib/db/schema";
import { excludeTestOrganization } from "@/lib/test-accounts";
import {
  addDaysToDateStr,
  copenhagenDayStart,
  copenhagenToday,
} from "@/lib/time/copenhagen";
import { copenhagenDateSql } from "@/lib/time/date-bounds";
import {
  MAX_SOURCES,
  OTHER_SOURCE,
  UNKNOWN_SOURCE,
} from "./acquisition-funnel-shared";
import { ACTIVATION_WINDOW_DAYS, activatedSql } from "./metric-definitions";
import { type CohortMonth, cohortMonths } from "./retention-cohorts";

/**
 * Visit → sign-up → activated → paying, per sign-up month and attribution
 * source (#1387). Sign-up and activated follow metric-definitions.ts; paying
 * is an `active` subscription now, as on the dashboard and in finance.
 *
 * Visits come from Umami, which is anonymous: they cannot be linked to a user
 * or to `users.attr_source`, so they exist per period only, never per source.
 */

/**
 * Sign-ups before this instant have had their whole activation window. A
 * Copenhagen midnight, so it (and the Umami cache key) is stable all day.
 */
export function funnelCutoff(now: Date = new Date()): Date {
  return copenhagenDayStart(
    addDaysToDateStr(copenhagenToday(now), -ACTIVATION_WINDOW_DAYS),
  );
}

/** The sign-up months that have at least one closed activation window. */
export function funnelMonths(months: number, cutoff: Date): CohortMonth[] {
  // Counted back from the last included instant: in the first days of a month
  // no window of that month has closed yet
  const lastDay = copenhagenToday(new Date(cutoff.getTime() - 1));
  return cohortMonths(lastDay, months).map((month) => ({
    ...month,
    end: month.end < cutoff ? month.end : cutoff,
  }));
}

export interface FunnelRow {
  month: string;
  source: string;
  signups: number;
  activated: number;
  /** Activated and paying: the funnel's last step. */
  paying: number;
  /** Paying without having been activated, so outside the funnel. */
  payingNotActivated: number;
}

/**
 * One row per sign-up month and source. Raw SQL through `execute`, so every
 * column is qualified inside the correlated subqueries.
 */
export function acquisitionFunnelQuery(opts: {
  from: Date;
  to: Date;
  population: SQL;
  includeTestAccounts?: boolean;
}): SQL {
  const realWorkspace = excludeTestOrganization(
    sql`paid_sub.organization_id`,
    opts.includeTestAccounts,
  );
  return sql`
    select
      month,
      source,
      count(*)::int as signups,
      count(*) filter (where activated)::int as activated,
      count(*) filter (where activated and paying)::int as paying,
      count(*) filter (where paying and not activated)::int as "payingNotActivated"
    from (
      select
        to_char(${copenhagenDateSql(sql`${users.createdAt}`)}, 'YYYY-MM') as month,
        coalesce(nullif(lower(trim(${users.attrSource})), ''), ${sql.raw(`'${UNKNOWN_SOURCE}'`)}) as source,
        ${activatedSql(opts.includeTestAccounts)} as activated,
        exists (
          select 1 from ${subscriptions} as paid_sub
          where paid_sub.user_id = ${users.id}
            and paid_sub.status = 'active'
            ${realWorkspace ? sql`and ${realWorkspace}` : sql``}
        ) as paying
      from ${users}
      where ${opts.population}
        and ${users.createdAt} >= ${opts.from.toISOString()}
        and ${users.createdAt} < ${opts.to.toISOString()}
    ) as cohort
    group by month, source
  `;
}

export interface FunnelCounts {
  signups: number;
  activated: number;
  paying: number;
  payingNotActivated: number;
}

function sum(rows: FunnelRow[]): FunnelCounts {
  const total = {
    signups: 0,
    activated: 0,
    paying: 0,
    payingNotActivated: 0,
  };
  for (const row of rows) {
    total.signups += Number(row.signups);
    total.activated += Number(row.activated);
    total.paying += Number(row.paying);
    total.payingNotActivated += Number(row.payingNotActivated);
  }
  return total;
}

/** Totals, one entry per month (newest first) and per source (largest first). */
export function assembleAcquisitionFunnel(months: string[], rows: FunnelRow[]) {
  const bySource = new Map<string, FunnelRow[]>();
  for (const row of rows) {
    const list = bySource.get(row.source);
    if (list) list.push(row);
    else bySource.set(row.source, [row]);
  }
  const sources = [...bySource]
    .map(([source, list]) => ({ source, ...sum(list) }))
    .sort((a, b) => b.signups - a.signups || a.source.localeCompare(b.source));
  // utm_source is whatever the link said, so the list is bounded
  const rest = sources.splice(MAX_SOURCES);
  if (rest.length > 0) {
    const restNames = new Set(rest.map((r) => r.source));
    sources.push({
      source: OTHER_SOURCE,
      ...sum(rows.filter((row) => restNames.has(row.source))),
    });
  }

  return {
    totals: sum(rows),
    cohorts: [...months].reverse().map((month) => ({
      month,
      ...sum(rows.filter((row) => row.month === month)),
    })),
    sources,
  };
}
