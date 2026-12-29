import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every place that updates or deletes `time_entries`. A change to what was
 * worked (hours, date, times, text, project, client, approval by editing) must
 * be logged with `logTimeEntryUpdates`/`logTimeEntryDeletions` in the same
 * transaction. A new write makes this test fail: log it, or add it here with
 * the reason why it needs no row of its own.
 */
const WRITERS: Record<string, { writes: number; why: string }> = {
  "app/api/desktop/sync/push/route.ts": {
    writes: 3,
    why: "Update and delete are logged. The third only detaches a prepaid card, inside the logged update.",
  },
  "lib/time/recurring-delete.ts": {
    writes: 1,
    why: "Only detaches the deleted recurring template.",
  },
  "lib/time/same-session-merge.ts": { writes: 1, why: "Logged." },
  "lib/trpc/routers/extension.ts": { writes: 2, why: "Both logged." },
  "lib/trpc/routers/clients.ts": { writes: 1, why: "Logged." },
  "lib/trpc/routers/projects.ts": { writes: 2, why: "Both logged." },
  "lib/trpc/routers/enterprise/checkin.ts": { writes: 2, why: "Both logged." },
  "lib/trpc/routers/enterprise/timesheet.ts": {
    writes: 5,
    why: "The cell's writes and the activity move are logged. Submitting the week only sets approvalStatus and is logged as timesheet_week_submitted.",
  },
  "lib/trpc/routers/time.ts": {
    writes: 16,
    why: "Edits, moves and deletions are logged. The rest set only the internal note, billing flags or the rate.",
  },
  "lib/trpc/routers/enterprise/team.ts": {
    writes: 3,
    why: "Only approvalStatus for a whole week, logged as timesheet_week_approved/rejected/reopened.",
  },
  "lib/trpc/routers/approvalRequests.ts": {
    writes: 2,
    why: "Only approvalStatus; the request with its entry ids is kept in time_approval_requests.",
  },
  "lib/trpc/routers/publicPortal.ts": {
    writes: 2,
    why: "Only approvalStatus; the customer's answer is kept in time_approval_requests and there is no user as actor.",
  },
  "lib/trpc/routers/invoices.ts": { writes: 5, why: "Only billing fields." },
  "lib/recurring-invoices/generate.ts": {
    writes: 1,
    why: "Only billing fields.",
  },
  "lib/rates/scheduled-service.ts": { writes: 1, why: "Only the rate." },
  "lib/trpc/routers/prepaid.ts": { writes: 2, why: "Only the prepaid card." },
  "lib/prepaid/entry-sync.ts": { writes: 1, why: "Only the prepaid card." },
  "lib/demo/seed-demo-data.ts": { writes: 1, why: "Only example data." },
};

const SRC = join(__dirname, "../..");
const WRITE =
  /\.\s*(?:update|delete)\(\s*(?:schema\.)?timeEntries\s*\)|(?:update|delete\s+from)\s+"?time_entries\b/gi;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return /^__(tests|model)__$/.test(entry.name) ? [] : sourceFiles(path);
    }
    return /\.tsx?$/.test(entry.name) && !/test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

describe("writes to time_entries", () => {
  it("are all accounted for in the audit log", () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles(SRC)) {
      const writes = readFileSync(file, "utf8").match(WRITE)?.length ?? 0;
      if (writes > 0) found[relative(SRC, file)] = writes;
    }
    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(WRITERS).map(([file, { writes }]) => [file, writes]),
      ),
    );
  });
});
