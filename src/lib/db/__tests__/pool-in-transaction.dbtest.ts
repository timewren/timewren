/**
 * Many simultaneous writes must not wait for each other's connections: work
 * inside a transaction uses the transaction's own connection and never asks
 * the pool (20 connections) for a second one.
 *
 * A barrier holds 20 transactions, the whole pool, open before any of them
 * continues. Without it the calls may happen to take turns, and code that
 * needs a second connection passes by luck.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const device = vi.hoisted(() => ({ userId: "", deviceId: "", orgId: "" }));
vi.mock("@/lib/desktop-auth", async (original) => ({
  ...(await original<object>()),
  authenticateDevice: async () => device,
}));
vi.mock("@/lib/desktop-org", () => ({
  resolveDesktopOrgId: async () => device.orgId,
}));
vi.mock("@/lib/desktop-rate-limit", () => ({
  getClientIp: () => "test",
  checkRateLimit: () => true,
}));

import { POST } from "@/app/api/desktop/sync/push/route";
import { db } from "@/lib/db";
import {
  absenceRequests,
  absenceTypes,
  clients,
  desktopDevices,
  employeeProfiles,
  invoices,
  organizationModules,
  prepaidPackages,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import { addDaysToDateStr } from "@/lib/time/copenhagen";
import { enterpriseTimesheetRouter } from "@/lib/trpc/routers/enterprise/timesheet";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const POOL = 20;
const CALLS = 40;
/** Calls that wait for each other may never settle, so each test gets a limit. */
const TIMEOUT_MS = 20_000;
/** Calls that wait for each other are cut off after this, never sooner. */
const IDLE_LIMIT_MS = 8_000;
/** Well below that limit, well above what a busy machine needs to answer. */
const MAX_WAIT_MS = 5_000;

/** Holds the first `POOL` transactions open until all of them have started. */
function holdPool() {
  let started = 0;
  let open = () => {};
  const barrier = new Promise<void>((resolve) => {
    open = resolve;
  });
  const original = db.transaction.bind(db);
  const spy = vi.spyOn(db, "transaction").mockImplementation(((
    run: (tx: unknown) => Promise<unknown>,
    ...rest: unknown[]
  ) =>
    (original as (...args: unknown[]) => Promise<unknown>)(
      async (tx: unknown) => {
        if (++started >= POOL) open();
        await barrier;
        return run(tx);
      },
      ...rest,
    )) as never);
  return { barrier, spy };
}

/** Runs all calls at once and times a plain query while the pool is full. */
async function runTogether<T>(calls: (() => Promise<T>)[]) {
  const { barrier, spy } = holdPool();
  try {
    const all = Promise.allSettled(calls.map((call) => call()));
    // Calls that are all rejected before their transaction never fill the pool.
    const filled = await Promise.race([
      barrier.then(() => true),
      all.then(() => false),
    ]);
    if (!filled) {
      const [first] = await all;
      throw new Error("no full pool", {
        cause: first.status === "rejected" ? first.reason : first.value,
      });
    }
    const start = performance.now();
    await db.execute(sql`select 1`);
    const waitedMs = performance.now() - start;
    const failed = (await all).filter((r) => r.status === "rejected");
    return {
      waitedMs,
      errors: failed.map((r) => String((r as PromiseRejectedResult).reason)),
    };
  } finally {
    spy.mockRestore();
  }
}

async function seedClient(account: Account) {
  const owner = { userId: account.userId, organizationId: account.orgId };
  const [client] = await db
    .insert(clients)
    .values({ ...owner, name: "Pool Client" })
    .returning({ id: clients.id });
  const [project] = await db
    .insert(projects)
    .values({ ...owner, clientId: client.id, name: "Pool Project" } as never)
    .returning({ id: projects.id });
  return { owner, clientId: client.id, projectId: project.id };
}

describe.skipIf(!enabled)(
  "a full pool of open transactions",
  {
    timeout: TIMEOUT_MS,
  },
  () => {
    const url = process.env.DATABASE_URL ?? "";
    const admin = enabled
      ? postgres(url, { max: 1, onnotice: () => {} })
      : null;
    const setting = "idle_in_transaction_session_timeout";
    const alter = async (action: string) => {
      const [row] =
        await admin!`select quote_ident(current_database()) as name`;
      await admin!.unsafe(`ALTER DATABASE ${row.name} ${action}`);
    };

    beforeAll(async () => {
      // Calls that do wait for each other fail after this instead of hanging.
      await alter(`SET ${setting} = '${IDLE_LIMIT_MS}ms'`);
      // Open the whole pool, so 20 transactions can start at once.
      await Promise.all(
        Array.from({ length: POOL }, () =>
          db.execute(sql`select pg_sleep(0.2)`),
        ),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      await alter(`RESET ${setting}`);
      await admin?.end();
    });

    it("creates every invoice", async () => {
      const account = await seedAccount();
      await seedCompanyProfile(account);
      const { clientId } = await seedClient(account);
      const { waitedMs, errors } = await runTogether(
        Array.from(
          { length: CALLS },
          () => () =>
            webCaller(account).invoices.create({
              clientId,
              issueDate: "2026-12-01",
              dueDate: "2026-12-15",
              amount: "100",
            }),
        ),
      );
      expect(errors).toEqual([]);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
      const rows = await db
        .select({ number: invoices.invoiceNumber })
        .from(invoices)
        .where(eq(invoices.organizationId, account.orgId));
      expect(rows).toHaveLength(CALLS);
    });

    it("creates every invoice from unbilled time", async () => {
      const account = await seedAccount();
      await seedCompanyProfile(account);
      const { owner, clientId, projectId } = await seedClient(account);
      const entries = await db
        .insert(timeEntries)
        .values(
          Array.from({ length: CALLS }, () => ({
            ...owner,
            clientId,
            projectId,
            hours: "1",
            billableRate: "100",
            date: new Date("2026-12-01"),
          })),
        )
        .returning({ id: timeEntries.id });
      const { waitedMs, errors } = await runTogether(
        entries.map(
          (entry) => () =>
            webCaller(account).invoices.generateFromTimeEntries({
              clientId,
              timeEntryIds: [entry.id],
            }),
        ),
      );
      expect(errors).toEqual([]);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
      const billed = await db
        .select({ isBilled: timeEntries.isBilled })
        .from(timeEntries)
        .where(eq(timeEntries.organizationId, account.orgId));
      expect(billed.filter((e) => e.isBilled)).toHaveLength(CALLS);
    });

    it("registers every absence on the timesheet", async () => {
      const account = await seedAccount();
      await db.insert(employeeProfiles).values({
        userId: account.userId,
        organizationId: account.orgId,
        role: "admin",
        employmentType: "full_time",
        weeklyHours: "37.0",
        workingDays: ["1", "2", "3", "4", "5", "6", "7"],
      } as never);
      await db.insert(organizationModules).values(
        ["core", "time", "enterprise"].map((moduleKey) => ({
          organizationId: account.orgId,
          moduleKey,
          isAvailable: true,
          isEnabled: true,
        })) as never,
      );
      const [type] = await db
        .insert(absenceTypes)
        .values({
          organizationId: account.orgId,
          name: "Pool Absence",
          requiresApproval: true,
        } as never)
        .returning({ id: absenceTypes.id });
      const caller = enterpriseTimesheetRouter.createCaller({
        db,
        headers: new Headers(),
        session: {
          user: { id: account.userId },
          activeOrganizationId: account.orgId,
        },
      } as never);
      const { waitedMs, errors } = await runTogether(
        Array.from(
          { length: CALLS },
          (_, i) => () =>
            caller.setAbsenceCell({
              date: addDaysToDateStr("2027-02-01", i),
              absenceTypeId: type.id,
              hours: 7.4,
            }),
        ),
      );
      expect(errors).toEqual([]);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
      const rows = await db
        .select({ id: absenceRequests.id })
        .from(absenceRequests)
        .where(eq(absenceRequests.organizationId, account.orgId));
      expect(rows).toHaveLength(CALLS);
    });

    it("accepts every prepaid entry from the desktop app", async () => {
      const account = await seedAccount();
      const { owner, clientId, projectId } = await seedClient(account);
      const [pkg] = await db
        .insert(prepaidPackages)
        .values({
          ...owner,
          clientId,
          name: "Hours",
          totalHours: "100",
          remainingHours: "100",
          hourlyRate: "50",
          totalValue: "5000",
          purchaseDate: new Date(),
        })
        .returning({ id: prepaidPackages.id });
      const deviceId = randomUUID();
      await db
        .insert(desktopDevices)
        .values({ id: deviceId, userId: account.userId, machineId: deviceId });
      Object.assign(device, {
        userId: account.userId,
        deviceId,
        orgId: account.orgId,
      });
      const { waitedMs, errors } = await runTogether(
        Array.from({ length: CALLS }, (_, i) => async () => {
          const response = await POST(
            new Request("http://localhost/api/desktop/sync/push", {
              method: "POST",
              body: JSON.stringify({
                entities: [
                  {
                    type: "time_entry",
                    action: "create",
                    localId: String(i),
                    // No client: the project's is looked up for the package.
                    data: {
                      projectId,
                      hours: "1",
                      date: "2026-12-01",
                      isPrepaid: true,
                      prepaidPackageId: pkg.id,
                    },
                  },
                ],
              }),
            }),
          );
          const body = await response.json();
          if (body.accepted?.length !== 1)
            throw new Error(JSON.stringify(body));
        }),
      );
      expect(errors).toEqual([]);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
      const [after] = await db
        .select({ remaining: prepaidPackages.remainingHours })
        .from(prepaidPackages)
        .where(eq(prepaidPackages.id, pkg.id));
      expect(Number(after.remaining)).toBe(100 - CALLS);
    });
  },
);
