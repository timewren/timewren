/**
 * scripts/close-double-check-ins.ts against a database, run as a command so
 * that its output and exit code are tested too. All of the output is compared:
 * it must only have counts. It counts the whole database, and this file has
 * its own because it uses `vi.` (vitest.dbtest.config.ts).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { db } from "@/lib/db";
import { checkIns, organizationModules, timeEntries } from "@/lib/db/schema";
import { presenceByUserDay } from "@/lib/enterprise/breaks";
import { closeDoubleCheckIns } from "@/lib/enterprise/double-check-ins";
import { seedEntry } from "@/lib/trpc/routers/__tests__/db-seed";
import { untilWaiting } from "@/lib/trpc/routers/__tests__/until-waiting";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const HOUR = 3_600_000;

let folder: string;

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/** Like testPostgres: a busy runner can need over 30 s for a connection. */
function patient(databaseUrl: string) {
  const url = new URL(databaseUrl);
  url.searchParams.set("connect_timeout", "60");
  return url.href;
}

/** Runs the script. Never throws: a failure is an exit code. */
function runScript(
  args: string[],
  { databaseUrl, cwd }: { databaseUrl?: string; cwd?: string },
) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (done) => {
      execFile(
        process.execPath,
        [
          "--import",
          tsx,
          resolve("scripts/close-double-check-ins.ts"),
          ...args,
        ],
        {
          cwd,
          env: {
            ...process.env,
            DATABASE_URL: databaseUrl && patient(databaseUrl),
            TSX_TSCONFIG_PATH: resolve("tsconfig.json"),
            NODE_OPTIONS: "",
            NODE_NO_WARNINGS: "1",
          },
        },
        (error, stdout, stderr) =>
          done({
            code: error ? Number(error.code ?? -1) : 0,
            stdout,
            stderr,
          }),
      );
    },
  );
}

const script = (...args: string[]) =>
  runScript(args, { databaseUrl: process.env.DATABASE_URL });

/** The numbers in the order they are printed. */
const counts = (
  employees: number,
  extra: number,
  checkedOut: number,
  old: number,
  unclear: number,
) =>
  `Employees with double check-ins: ${employees}
Extra open check-ins: ${extra}
Employees already checked out of one, skipped: ${checkedOut}
Employees, newest over a day old: ${old}
Employees to look at by hand first: ${unclear}
`;

const usage = `Usage: close-double-check-ins [--apply --undo-file <new file> | --undo <file>]
`;

const stopped = (code: string) =>
  `Stopped by an error (${code}). Run it without options to see the counts, and keep the undo file if there is one.
`;

const undoPath = (name: string) => join(folder, name);

const missing = (path: string) =>
  expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });

/** Open check-ins this many ms after `from`, made in the order given. */
async function openCheckIns(
  employee: Pick<Account, "userId" | "orgId">,
  from: number,
  offsets: number[],
) {
  const ids: string[] = [];
  for (const offset of offsets) {
    const [row] = await db
      .insert(checkIns)
      .values({
        userId: employee.userId,
        organizationId: employee.orgId,
        checkedInAt: new Date(from + offset),
      })
      .returning({ id: checkIns.id });
    ids.push(row.id);
  }
  return ids;
}

const allCheckIns = () => db.select().from(checkIns).orderBy(asc(checkIns.id));

const checkInsOf = (userId: string) =>
  db
    .select()
    .from(checkIns)
    .where(eq(checkIns.userId, userId))
    .orderBy(asc(checkIns.checkedInAt));

const openOf = (userId: string) =>
  db
    .select()
    .from(checkIns)
    .where(and(eq(checkIns.userId, userId), isNull(checkIns.checkedOutAt)));

/** Checks out of a check-in now, with a time entry unless told otherwise. */
async function checkOutOf(employee: Account, id: string, withEntry = true) {
  const entry = withEntry ? await seedEntry(employee) : null;
  await db
    .update(checkIns)
    .set({ checkedOutAt: new Date(), timeEntryId: entry?.id })
    .where(eq(checkIns.id, id));
}

/** The database, but the answer to a commit never arrives. */
async function losesCommits() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  // Read before the address becomes the proxy's own.
  const [port, host] = [Number(url.port || 5432), url.hostname];
  const ready = Buffer.from("Z\0\0\0\x05I", "latin1");
  const proxy = createServer((client) => {
    const server = connect(port, host);
    let committing = false;
    client.on("data", (data) => {
      committing ||= data.includes("commit");
      server.write(data);
    });
    server.on("data", (data) => {
      if (committing && data.includes(ready)) client.destroy();
      else if (!client.destroyed) client.write(data);
    });
    client.on("close", () => server.destroy());
    server.on("close", () => client.destroy());
    client.on("error", () => {});
    server.on("error", () => {});
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  url.hostname = "127.0.0.1";
  url.port = String((proxy.address() as AddressInfo).port);
  return { databaseUrl: url.href, close: () => proxy.close() };
}

/** The SQL the runbook uses: "count", or "list" for who to look at. */
async function runbookSql(name: "count" | "list") {
  const text = await readFile(
    `scripts/sql/double-check-ins-${name}.sql`,
    "utf8",
  );
  return sql.raw(text.replace(/;\s*$/, ""));
}

/** An account that can check in and out itself. */
async function seedAttendance() {
  const account = await seedAccount();
  await db.insert(organizationModules).values({
    id: randomUUID(),
    organizationId: account.orgId,
    moduleKey: "enterprise",
    isAvailable: true,
    isEnabled: true,
  });
  return account;
}

/**
 * Employees with 0, 1, 2 and 3 open check-ins, and one with a single open
 * check-in in each of two organizations, which is not double.
 */
async function seedAll() {
  const now = Date.now();
  const none = await seedAccount();
  const one = await seedMember(none);
  const two = await seedMember(none);
  const three = await seedAccount();
  const both = await seedMember(three);
  await openCheckIns(one, now - HOUR, [0]);
  // The one made first in the database is not the oldest.
  const [twoNew, twoOld] = await openCheckIns(two, now - HOUR, [40, 0]);
  const [threeMid, threeOld, threeNew] = await openCheckIns(
    three,
    now - 50 * HOUR,
    [15, 0, 900],
  );
  await openCheckIns(both, now - HOUR, [0]);
  await openCheckIns(
    { userId: both.userId, orgId: none.orgId },
    now - HOUR,
    [20],
  );
  return {
    one,
    two,
    three,
    both,
    twoOld,
    twoNew,
    threeOld,
    threeMid,
    threeNew,
  };
}

describe.skipIf(!enabled)("double check-ins", () => {
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "tt-double-check-ins-"));
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));
  beforeEach(async () => {
    await db.delete(checkIns);
    await db.delete(timeEntries);
  });

  it("only counts without options", async () => {
    expect(await script()).toEqual({
      code: 0,
      stdout: counts(0, 0, 0, 0, 0),
      stderr: "",
    });

    await seedAll();
    const before = await allCheckIns();

    expect(await script()).toEqual({
      code: 0,
      stdout: counts(2, 3, 0, 1, 0),
      stderr: "",
    });
    expect(await allCheckIns()).toEqual(before);
  });

  it("keeps the oldest and closes the others when they started", async () => {
    const { two, three, twoOld, twoNew, threeOld, threeMid, threeNew } =
      await seedAll();
    const before = await allCheckIns();
    const path = undoPath("closes.json");

    expect(await script("--apply", "--undo-file", path)).toEqual({
      code: 0,
      stdout: `Closed: 3\nThe undo file is saved.\n${counts(0, 0, 0, 0, 0)}`,
      stderr: "",
    });

    const extra = new Set([twoNew, threeMid, threeNew]);
    expect(await allCheckIns()).toEqual(
      before.map((row) =>
        extra.has(row.id) ? { ...row, checkedOutAt: row.checkedInAt } : row,
      ),
    );
    expect(await openOf(two.userId)).toMatchObject([{ id: twoOld }]);
    expect(await openOf(three.userId)).toMatchObject([{ id: threeOld }]);
    expect(await db.select().from(timeEntries)).toEqual([]);

    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(await readFile(path, "utf8"));
    expect(saved).toHaveLength(2);
    expect(saved).toEqual(
      expect.arrayContaining([
        { kept: twoOld, closed: [twoNew] },
        { kept: threeOld, closed: [threeMid, threeNew] },
      ]),
    );

    // Once more: nothing to do, and no file for it.
    const again = undoPath("closes-again.json");
    const after = await allCheckIns();
    expect(await script("--apply", "--undo-file", again)).toEqual({
      code: 0,
      stdout: `Closed: 0\n${counts(0, 0, 0, 0, 0)}`,
      stderr: "",
    });
    expect(await allCheckIns()).toEqual(after);
    await missing(again);
  });

  it("gives one time entry for the time, and no hours for the closed one", async () => {
    const account = await seedAttendance();
    await openCheckIns(account, Date.now() - HOUR, [0, 30]);
    await script("--apply", "--undo-file", undoPath("hours.json"));

    // What reports, payroll and breaks are made from
    const presence = presenceByUserDay(await checkInsOf(account.userId));
    expect([...presence]).toEqual([]);

    const { enterprise } = webCaller(account);
    expect((await enterprise.checkOut()).hours).toBeCloseTo(1, 1);
    await expect(enterprise.checkOut()).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      await db
        .select()
        .from(timeEntries)
        .where(eq(timeEntries.userId, account.userId)),
    ).toHaveLength(1);
  });

  it("skips employees who have checked out of one", async () => {
    const now = Date.now();
    const sure = await seedAccount();
    const [kept, extra] = await openCheckIns(sure, now - HOUR, [0, 30]);
    const half = await seedAttendance();
    const { enterprise } = webCaller(half);
    const [left] = await openCheckIns(half, now - HOUR, [0, 30]);
    await enterprise.checkOut();
    expect(await openOf(half.userId)).toMatchObject([{ id: left }]);
    // Two left, far apart and with no time entry: skipped too, not a reason
    // to stop.
    const third = await seedAccount();
    const ids = await openCheckIns(third, now - 3 * HOUR, [0, 20, 2 * HOUR]);
    await checkOutOf(third, ids[1], false);
    const before = await allCheckIns();
    const path = undoPath("half.json");

    expect(await script()).toEqual({
      code: 0,
      stdout: counts(1, 1, 2, 0, 0),
      stderr: "",
    });
    expect(await script("--apply", "--undo-file", path)).toEqual({
      code: 0,
      stdout: `Closed: 1\nThe undo file is saved.\n${counts(0, 0, 2, 0, 0)}`,
      stderr: "",
    });
    const after = before.map((row) =>
      row.id === extra ? { ...row, checkedOutAt: row.checkedInAt } : row,
    );
    expect(await allCheckIns()).toEqual(after);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual([
      { kept, closed: [extra] },
    ]);

    // Only the skipped ones are left: nothing to do, and no file for it.
    const again = undoPath("half-again.json");
    expect(await script("--apply", "--undo-file", again)).toEqual({
      code: 0,
      stdout: `Closed: 0\n${counts(0, 0, 2, 0, 0)}`,
      stderr: "",
    });
    expect(await allCheckIns()).toEqual(after);
    await missing(again);

    // The employee can still check out, and that counts the time again.
    expect((await enterprise.checkOut()).id).toBe(left);
    expect(
      await db
        .select()
        .from(timeEntries)
        .where(eq(timeEntries.userId, half.userId)),
    ).toHaveLength(2);
  });

  it("does not count check-ins that only look like it", async () => {
    const now = Date.now();
    const closed = async (
      employee: Pick<Account, "userId" | "orgId">,
      from: number,
      to: number,
    ) => {
      const [id] = await openCheckIns(employee, from, [0]);
      await db
        .update(checkIns)
        .set({ checkedOutAt: new Date(to) })
        .where(eq(checkIns.id, id));
    };
    // Checked out after 20 seconds, and in again 10 seconds later
    const again = await seedAccount();
    await closed(again, now - HOUR, now - HOUR + 20_000);
    await openCheckIns(again, now - HOUR, [30_000]);
    // In another organization, and a colleague, at the same time
    const member = await seedMember(again);
    await closed(member, now - HOUR, now);
    const elsewhere = await seedAccount();
    await openCheckIns(
      { userId: member.userId, orgId: elsewhere.orgId },
      now - HOUR,
      [30],
    );
    const colleague = await seedMember(again);
    await openCheckIns(colleague, now - HOUR, [30]);
    // Started long before
    const long = await seedAccount();
    await closed(long, now - 3 * HOUR, now);
    await openCheckIns(long, now - HOUR, [0]);

    expect((await script()).stdout).toBe(counts(0, 0, 0, 0, 0));
  });

  it("gives the same with the SQL in the runbook", async () => {
    const countSql = await runbookSql("count");
    const listSql = await runbookSql("list");
    const run = async () => {
      const [row] = await db.execute<Record<string, string>>(countSql);
      return `${Object.values(row).join("|")}\n`;
    };
    expect(await run()).toBe(counts(0, 0, 0, 0, 0));

    const { one } = await seedAll();
    const left = await seedAccount();
    const [, leftNew] = await openCheckIns(left, Date.now() - HOUR, [0, 30]);
    await checkOutOf(left, leftNew);
    const far = await seedAccount();
    await openCheckIns(far, Date.now() - 3 * HOUR, [0, 2 * HOUR]);
    // Three, checked out of one
    const third = await seedAccount();
    const ids = await openCheckIns(third, Date.now() - HOUR, [0, 9, 30]);
    await checkOutOf(third, ids[2], false);
    const entry = await seedEntry(one);
    await db
      .update(checkIns)
      .set({ timeEntryId: entry.id })
      .where(eq(checkIns.userId, one.userId));
    await openCheckIns(one, Date.now() - HOUR, [10]);

    expect(await run()).toBe(counts(4, 5, 2, 1, 2));
    expect((await script()).stdout).toBe(counts(4, 5, 2, 1, 2));
    const listed = await db.execute<Record<string, unknown>>(listSql);
    const yes = (userId: string) => {
      const row = listed.find((employee) => employee.user_id === userId);
      return Object.entries(row ?? {})
        .filter(([, value]) => value === true)
        .map(([key]) => key);
    };
    expect(listed).toHaveLength(4);
    expect(yes(far.userId)).toEqual(["far_apart"]);
    expect(yes(one.userId)).toEqual(["open_has_entry"]);
    expect(yes(left.userId)).toEqual(["checked_out_of_one"]);
    expect(yes(third.userId)).toEqual(["checked_out_of_one"]);
  });

  it("limits the whole transaction", async () => {
    await seedAll();
    const limit = await db.transaction(async (tx) => {
      await closeDoubleCheckIns(tx as unknown as typeof db, async () => {});
      const [row] = await tx.execute<{ value: string }>(
        sql`SELECT current_setting('transaction_timeout', true) AS value`,
      );
      return row.value;
    });
    expect(limit).toBe("1min");
  });

  it("opens them again with the undo file", async () => {
    await seedAll();
    const before = await allCheckIns();
    const path = undoPath("back.json");
    await script("--apply", "--undo-file", path);

    expect(await script("--undo", path)).toEqual({
      code: 0,
      stdout: "Opened again: 3\nLeft alone, changed or not found: 0\n",
      stderr: "",
    });
    expect(await allCheckIns()).toEqual(before);
    expect(await script("--undo", path)).toEqual({
      code: 0,
      stdout: "Opened again: 0\nLeft alone, changed or not found: 3\n",
      stderr: "",
    });
    expect(await allCheckIns()).toEqual(before);
  });

  it("opens only the ones nobody has touched since", async () => {
    const { two, three, twoOld, threeMid, threeNew } = await seedAll();
    const fourth = await seedAccount();
    const [, fourthNew] = await openCheckIns(fourth, Date.now() - HOUR, [0, 9]);
    const path = undoPath("touched.json");
    await script("--apply", "--undo-file", path);

    // One has checked out, one check-in has other times, one has an entry.
    await db
      .update(checkIns)
      .set({ checkedOutAt: new Date() })
      .where(eq(checkIns.id, twoOld));
    await db
      .update(checkIns)
      .set({ checkedOutAt: new Date() })
      .where(eq(checkIns.id, threeMid));
    const entry = await seedEntry(fourth);
    await db
      .update(checkIns)
      .set({ timeEntryId: entry.id })
      .where(eq(checkIns.id, fourthNew));

    expect(await script("--undo", path)).toEqual({
      code: 0,
      stdout: "Opened again: 1\nLeft alone, changed or not found: 3\n",
      stderr: "",
    });
    expect(await openOf(two.userId)).toEqual([]);
    expect((await openOf(three.userId)).map((row) => row.id)).toContain(
      threeNew,
    );
    expect(await openOf(three.userId)).toHaveLength(2);
    expect(await openOf(fourth.userId)).toHaveLength(1);
  });

  it("takes the lock of a check-in at the same time", async () => {
    const account = await seedAttendance();
    const { enterprise } = webCaller(account);
    // Makes the employee profile, which would be made while it waits below
    await enterprise.getCheckInStatus();
    const [oldest] = await openCheckIns(account, Date.now() - HOUR, [0, 30]);

    const { checkIn, close, advisory } = await db.transaction(async (gate) => {
      await gate
        .select({ id: checkIns.id })
        .from(checkIns)
        .where(eq(checkIns.userId, account.userId))
        .for("update");
      const checkIn = enterprise.checkIn();
      checkIn.catch(() => {});
      await untilWaiting(gate);
      const close = closeDoubleCheckIns(db, async () => {});
      close.catch(() => {});
      await untilWaiting(gate, 2);
      const [row] = await gate.execute<{ waiting: number }>(
        sql`SELECT count(*)::int AS waiting FROM pg_locks
            WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      );
      return { checkIn, close, advisory: row.waiting };
    });

    expect(await Promise.allSettled([checkIn, close])).toMatchObject([
      { status: "rejected", reason: { code: "BAD_REQUEST" } },
      { status: "fulfilled", value: { closed: 1 } },
    ]);
    // The script waits for the check-in itself, not just for the rows.
    expect(advisory).toBe(1);
    expect(await openOf(account.userId)).toMatchObject([{ id: oldest }]);
  });

  it.each([
    { name: "one of two", offsets: [0, 30] },
    { name: "one of three", offsets: [0, 20, 30] },
  ])("skips one who checks out of $name meanwhile", async ({ offsets }) => {
    const account = await seedAccount();
    const ids = await openCheckIns(account, Date.now() - HOUR, offsets);
    const newest = ids[ids.length - 1];
    const checkedOutAt = new Date();
    const save = vi.fn(async () => {});

    const { close } = await db.transaction(async (checkOut) => {
      await checkOut
        .update(checkIns)
        .set({ checkedOutAt })
        .where(eq(checkIns.id, newest));
      const close = closeDoubleCheckIns(db, save);
      close.catch(() => {});
      await untilWaiting(checkOut);
      return { close };
    });

    expect(await close).toEqual({ closed: 0 });
    expect(save).not.toHaveBeenCalled();
    expect(await checkInsOf(account.userId)).toMatchObject(
      ids.map((id) => ({
        id,
        checkedOutAt: id === newest ? checkedOutAt : null,
      })),
    );
  });

  it.each([
    {
      name: "check-ins far apart",
      seed: (account: Account) =>
        openCheckIns(account, Date.now() - 3 * HOUR, [0, 2 * HOUR]),
    },
    {
      name: "a time entry on an open check-in",
      seed: async (account: Account) => {
        const [id] = await openCheckIns(account, Date.now() - HOUR, [0, 30]);
        const entry = await seedEntry(account);
        await db
          .update(checkIns)
          .set({ timeEntryId: entry.id })
          .where(eq(checkIns.id, id));
      },
    },
  ])("changes nothing for anyone with $name", async ({ seed }) => {
    const [clear, unclear] = [await seedAccount(), await seedAccount()];
    await openCheckIns(clear, Date.now() - HOUR, [0, 30]);
    await seed(unclear);
    const before = await allCheckIns();
    const path = undoPath("unclear.json");

    expect(await script()).toEqual({
      code: 0,
      stdout: counts(2, 2, 0, 0, 1),
      stderr: "",
    });
    expect(await script("--apply", "--undo-file", path)).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "Nothing was changed. Employees to look at by hand first: 1. Their open check-ins are more than a minute apart, or one of them already has a time entry.\n",
    });
    expect(await allCheckIns()).toEqual(before);
    await missing(path);
  });

  it("changes nothing when the undo file cannot be saved", async () => {
    await seedAll();
    const before = await allCheckIns();
    const path = undoPath("taken.json");
    await writeFile(path, "earlier");

    expect(await script("--apply", "--undo-file", path)).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "Nothing was changed. The undo file already exists. Keep it, and use a new name.\n",
    });
    expect(await allCheckIns()).toEqual(before);
    expect(await readFile(path, "utf8")).toBe("earlier");
    await unlink(path);

    expect(
      await script("--apply", "--undo-file", join(folder, "none", "x.json")),
    ).toEqual({ code: 1, stdout: "", stderr: stopped("ENOENT") });
    expect(await allCheckIns()).toEqual(before);
  });

  it("says that the outcome is unknown when the answer is lost", async () => {
    await seedAll();
    const before = await allCheckIns();
    const path = undoPath("lost.json");
    const { databaseUrl, close } = await losesCommits();
    try {
      expect(
        await runScript(["--apply", "--undo-file", path], { databaseUrl }),
      ).toEqual({
        code: 1,
        stdout: "",
        stderr:
          "Stopped by an error (CONNECTION_CLOSED). It is not known whether the check-ins were closed. Keep the undo file, and run it without options to see the counts. If they are not closed, use a new file name.\n",
      });
    } finally {
      close();
    }

    // This time they were, and the file works.
    expect((await script()).stdout).toBe(counts(0, 0, 0, 0, 0));
    expect((await script("--undo", path)).stdout).toBe(
      "Opened again: 3\nLeft alone, changed or not found: 0\n",
    );
    expect(await allCheckIns()).toEqual(before);
  });

  it("does not use a database it finds in .env.local", async () => {
    await writeFile(
      join(folder, ".env.local"),
      `DATABASE_URL=${process.env.DATABASE_URL}\n`,
    );
    expect(await runScript([], { cwd: folder })).toEqual({
      code: 1,
      stdout: "",
      stderr: "DATABASE_URL is not set.\n",
    });
  });

  it("gives up on a long wait, and prints only the code", async () => {
    const { twoOld } = await seedAll();
    const before = await allCheckIns();
    const path = undoPath("waits.json");

    const result = await db.transaction(async (gate) => {
      await gate
        .select({ id: checkIns.id })
        .from(checkIns)
        .where(eq(checkIns.id, twoOld))
        .for("update");
      return script("--apply", "--undo-file", path);
    });

    expect(result).toEqual({ code: 1, stdout: "", stderr: stopped("55P03") });
    expect(await allCheckIns()).toEqual(before);
    await missing(path);
  });

  it("does nothing with options it does not know", async () => {
    await seedAll();
    const before = await allCheckIns();
    const path = undoPath("options.json");
    const wrong = undoPath("wrong.json");
    await writeFile(wrong, JSON.stringify([{ kept: "secret", closed: [] }]));

    for (const args of [
      ["--apply"],
      ["--undo-file", path],
      ["--aply", "--undo-file", path],
      ["--apply", "--undo-file", path, "--undo", path],
    ]) {
      expect(await script(...args)).toEqual({
        code: 1,
        stdout: "",
        stderr: usage,
      });
    }
    expect(await script("--undo", wrong)).toEqual({
      code: 1,
      stdout: "",
      stderr: "This is not an undo file from this script.\n",
    });
    expect(await allCheckIns()).toEqual(before);
    await missing(path);
  });
});
