/**
 * `create_time_entries`: up to 50 entries in one call. Each row goes through
 * `time.create`, so rates, klippekort and locks apply as for single entries.
 */
import { createHash } from "node:crypto";
import { resolveAutoPrepaidPackageId } from "@/lib/api/prepaid-auto";
import type { appRouter } from "@/lib/trpc/routers/index";
import { errorText } from "./mcp-format";

type Caller = ReturnType<typeof appRouter.createCaller>;

export const MAX_BATCH_ENTRIES = 50;

export interface BatchRow {
  clientId?: string;
  projectId?: string;
  description: string;
  hours: number;
  date: string;
  startTime?: string;
  endTime?: string;
  isBillable?: boolean;
  billableRate?: string;
  activityTypeId?: string;
  prepaid?: "auto";
  prepaidPackageId?: string;
}

/**
 * The row's `clientEntryId`, derived from user, key and row number: a resent
 * batch finds the rows it already saved. The column is unique across all users.
 */
export function batchEntryId(userId: string, key: string, row: number): string {
  const hex = createHash("sha256")
    .update(JSON.stringify([userId, key, row]))
    .digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `a${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/** What the preview can check without writing */
function previewProblem(
  row: BatchRow,
  clientIds: Set<string>,
  projectIds: Set<string>,
): string | null {
  if (!(row.hours > 0)) return "hours: must be greater than 0";
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
    Number.isNaN(Date.parse(row.date))
  ) {
    return "date: must be YYYY-MM-DD";
  }
  if (row.prepaid && row.prepaidPackageId) {
    return 'Send either prepaid: "auto" or prepaidPackageId, not both';
  }
  if (row.clientId && !clientIds.has(row.clientId)) {
    return "clientId: client not found";
  }
  if (row.projectId && !projectIds.has(row.projectId)) {
    return "projectId: project not found";
  }
  return null;
}

export async function createTimeEntriesBatch(input: {
  caller: Caller;
  userId: string;
  rows: BatchRow[];
  idempotencyKey?: string;
  dryRun?: boolean;
}) {
  const { caller, userId, rows, idempotencyKey, dryRun } = input;

  if (dryRun) {
    const [clients, projects] = await Promise.all([
      caller.clients.list(),
      caller.projects.list(),
    ]);
    const clientIds = new Set(clients.map((c) => c.id));
    const projectIds = new Set(projects.map((p) => p.id));
    const results = [];
    for (const [i, row] of rows.entries()) {
      const error = previewProblem(row, clientIds, projectIds);
      results.push(
        error
          ? { row: i + 1, ok: false as const, error }
          : {
              row: i + 1,
              ok: true as const,
              date: row.date,
              hours: row.hours,
              description: row.description,
              internalTime: !row.clientId && !row.projectId,
            },
      );
    }
    const valid = results.filter((r) => r.ok);
    return {
      dryRun: true,
      valid: valid.length,
      failed: results.length - valid.length,
      totalHours: valid.reduce((sum, r) => sum + r.hours, 0),
      results,
    };
  }

  const results: Array<
    | { row: number; ok: true; id: string; alreadyExisted: boolean }
    | { row: number; ok: false; error: string }
  > = [];
  // In order: klippekort deductions depend on the rows before
  for (const [i, { prepaid, prepaidPackageId, ...row }] of rows.entries()) {
    try {
      if (prepaid && prepaidPackageId) {
        throw new Error("both prepaid fields");
      }
      const packageId = prepaid
        ? await resolveAutoPrepaidPackageId(caller, row)
        : prepaidPackageId;
      const entry = await caller.time.create({
        ...row,
        prepaidPackageId: packageId ?? undefined,
        clientEntryId: idempotencyKey
          ? batchEntryId(userId, idempotencyKey, i + 1)
          : undefined,
      });
      results.push({
        row: i + 1,
        ok: true,
        id: entry.id,
        alreadyExisted: "deduplicated" in entry && entry.deduplicated === true,
      });
    } catch (error) {
      results.push({
        row: i + 1,
        ok: false,
        error:
          prepaid && prepaidPackageId
            ? 'Send either prepaid: "auto" or prepaidPackageId, not both'
            : errorText(error),
      });
    }
  }
  return {
    created: results.filter((r) => r.ok && !r.alreadyExisted).length,
    alreadyExisted: results.filter((r) => r.ok && r.alreadyExisted).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}
