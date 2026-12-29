/**
 * Close double open check-ins (#1727). See docs/runbooks/double-check-ins.md.
 *
 *   npx tsx scripts/close-double-check-ins.ts                              # counts only
 *   npx tsx scripts/close-double-check-ins.ts --apply --undo-file <new file>
 *   npx tsx scripts/close-double-check-ins.ts --undo <file>
 *
 * In the Docker image: node scripts/runtime/close-double-check-ins.mjs
 *
 * Uses DATABASE_URL from the environment and never reads .env.local, so that the
 * counts of a local database are not taken for those of production. Prints
 * counts only, never ids, names or times. The undo file has the ids of the
 * check-ins and is readable by its owner only.
 */
import { open, readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import { pgErrorCode } from "@/lib/db/pg-errors";
import * as schema from "@/lib/db/schema";
import {
  type ClosedCheckIns,
  closeDoubleCheckIns,
  countDoubleCheckIns,
  reopenCheckIns,
  StoppedError,
} from "@/lib/enterprise/double-check-ins";

const USAGE =
  "Usage: close-double-check-ins [--apply --undo-file <new file> | --undo <file>]";

const undoFile = z
  .array(
    z.object({
      kept: z.string().uuid(),
      closed: z.array(z.string().uuid()).min(1),
    }),
  )
  .min(1);

function readArgs() {
  try {
    const { values } = parseArgs({
      options: {
        apply: { type: "boolean", default: false },
        "undo-file": { type: "string" },
        undo: { type: "string" },
      },
    });
    const { apply, undo, "undo-file": saveTo } = values;
    if (apply !== Boolean(saveTo)) return null;
    if (undo !== undefined && (apply || !undo)) return null;
    return { saveTo, undo };
  } catch {
    return null;
  }
}

/** The undo file is saved, but the database has not said that it is done. */
let unknownOutcome = false;

/** Never overwrites: an earlier undo file may be the only way back. */
async function saveNewFile(path: string, closed: ClosedCheckIns[]) {
  const file = await open(path, "wx", 0o600).catch((error) => {
    if (error.code !== "EEXIST") throw error;
    throw new StoppedError(
      "Nothing was changed. The undo file already exists. Keep it, and use a new name.",
    );
  });
  try {
    await file.writeFile(`${JSON.stringify(closed)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  unknownOutcome = true;
}

async function readUndoFile(path: string): Promise<ClosedCheckIns[]> {
  const text = await readFile(path, "utf8");
  try {
    return undoFile.parse(JSON.parse(text));
  } catch {
    // The parser's own message quotes the file
    throw new StoppedError("This is not an undo file from this script.");
  }
}

async function main() {
  const args = readArgs();
  if (!args) throw new StoppedError(USAGE);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new StoppedError("DATABASE_URL is not set.");
  const saved = args.undo ? await readUndoFile(args.undo) : null;

  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  const db = drizzle(client, { schema });
  try {
    if (saved) {
      const { reopened, left } = await reopenCheckIns(db, saved);
      console.log(`Opened again: ${reopened}`);
      console.log(`Left alone, changed or not found: ${left}`);
      return;
    }
    const { saveTo } = args;
    if (saveTo) {
      const { closed } = await closeDoubleCheckIns(db, (list) =>
        saveNewFile(saveTo, list),
      );
      unknownOutcome = false;
      console.log(`Closed: ${closed}`);
      if (closed > 0) console.log("The undo file is saved.");
    }
    const counts = await countDoubleCheckIns(db);
    console.log(`Employees with double check-ins: ${counts.employees}`);
    console.log(`Extra open check-ins: ${counts.extraCheckIns}`);
    console.log(
      `Employees already checked out of one, skipped: ${counts.checkedOutOfOne}`,
    );
    console.log(`Employees, newest over a day old: ${counts.olderThanADay}`);
    console.log(`Employees to look at by hand first: ${counts.unclear}`);
  } finally {
    await client.end({ timeout: 5 });
  }
}

function describeError(error: unknown) {
  if (error instanceof StoppedError) return error.message;
  // A database error can quote ids and the connection, so only its code
  const stopped = `Stopped by an error (${pgErrorCode(error) ?? "unknown"}).`;
  return unknownOutcome
    ? `${stopped} It is not known whether the check-ins were closed. Keep the undo file, and run it without options to see the counts. If they are not closed, use a new file name.`
    : `${stopped} Run it without options to see the counts, and keep the undo file if there is one.`;
}

main().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
