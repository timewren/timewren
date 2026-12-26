/**
 * `outputSchema` for the read tools. Loose on purpose: they name what an agent
 * can rely on, and `detail: "full"` adds more fields.
 */
import { z } from "zod";

const row = z.looseObject({ id: z.string() });
const note = z.string().optional();
const rows = (key: string) => z.looseObject({ [key]: z.array(row), note });

export const OUTPUT_SCHEMAS = {
  whoami: z.looseObject({
    userId: z.string(),
    organizationId: z.string().nullable(),
    organizationName: z.string().nullable(),
    currency: z.string(),
    timeZone: z.string(),
    language: z.string(),
    today: z.string(),
    scopes: z.array(z.string()),
  }),
  list_clients: rows("clients"),
  get_client: row,
  list_projects: rows("projects"),
  find: z.looseObject({ matches: z.array(row) }),
  list_time_entries: z.looseObject({ entries: z.array(row), note }),
  preview_invoice: z.looseObject({
    entryCount: z.number(),
    totalAmount: z.string(),
    hoursWithoutRate: z.number(),
    lineItems: z.array(z.looseObject({ timeEntryId: z.string() })),
    timeEntryIds: z.array(z.string()),
  }),
  list_activity_types: z.looseObject({}),
  list_prepaid_packages: rows("packages"),
  unbilled_summary: z.looseObject({
    totalHours: z.string(),
    totalAmount: z.string(),
    byClient: z.array(z.looseObject({ clientId: z.string().nullable() })),
  }),
  list_invoices: rows("invoices"),
  week_timesheet: z.looseObject({}),
  timer_status: z.looseObject({
    running: z.boolean(),
    paused: z.boolean(),
    elapsedHours: z.number(),
  }),
  klippekort_status: z.looseObject({}),
  klippekort_usage: row.extend({
    remainingHours: z.string().nullable(),
    forecast: z.looseObject({
      hoursPerWeek: z.number(),
      expectedEmptyDate: z.string().nullable(),
    }),
    usage: z.array(z.looseObject({ hours: z.string() })),
  }),
  list_tasks: rows("tasks"),
  get_invoice: row.extend({
    hoursWithoutRate: z.number(),
    missingPriceLines: z.array(z.looseObject({ description: z.string() })),
    lines: z.array(row),
  }),
  export_time_report: z.looseObject({ csv: z.string() }),
  period_report: z.looseObject({
    totalHours: z.string(),
    totalRevenue: z.string(),
    groups: z.array(z.looseObject({ name: z.string(), hours: z.string() })),
  }),
};
