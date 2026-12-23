import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { db } from "@/lib/db";
import {
  checkIns,
  clients,
  desktopDevices,
  orgAuditLogs,
  organizationModules,
  organizations,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import { generateDeviceToken } from "@/lib/desktop-auth";
import { entryDateFromStr, toCopenhagenDateStr } from "@/lib/time/copenhagen";
import {
  type Account,
  deviceCaller,
  seedAccount,
  webCaller,
} from "../ext/__tests__/fixture";

// The device token is signed with the app secret.
vi.stubEnv("BETTER_AUTH_SECRET", "test-only-signing-secret");

const { POST: desktopPush } = await import("@/app/api/desktop/sync/push/route");

/**
 * Every way of changing or deleting an existing time entry leaves a row in the
 * organisation's audit log, written in the same transaction as the change.
 */

const TODAY = toCopenhagenDateStr(new Date());

interface World extends Account {
  clientId: string;
  projectId: string;
  otherProjectId: string;
}

async function seedWorld(): Promise<World> {
  const account = await seedAccount();
  const owned = { userId: account.userId, organizationId: account.orgId };
  await db.insert(organizationModules).values(
    ["enterprise", "projects", "clients", "time"].map((moduleKey) => ({
      organizationId: account.orgId,
      moduleKey,
      isAvailable: true,
      isEnabled: true,
    })) as never,
  );
  const [client] = await db
    .insert(clients)
    .values({ ...owned, name: "Kunde A" })
    .returning();
  const [project, other] = await db
    .insert(projects)
    .values([
      { ...owned, name: "Projekt A", clientId: client.id },
      { ...owned, name: "Projekt B", clientId: client.id },
    ])
    .returning();
  return {
    ...account,
    clientId: client.id,
    projectId: project.id,
    otherProjectId: other.id,
  };
}

async function seedEntry(
  world: World,
  values: Partial<typeof timeEntries.$inferInsert> = {},
) {
  const [row] = await db
    .insert(timeEntries)
    .values({
      userId: world.userId,
      organizationId: world.orgId,
      projectId: world.projectId,
      description: "Original",
      hours: "2",
      date: entryDateFromStr(TODAY),
      ...values,
    })
    .returning();
  return row;
}

type Entry = Awaited<ReturnType<typeof seedEntry>>;

const auditRows = (world: World) =>
  db.query.orgAuditLogs.findMany({
    where: eq(orgAuditLogs.organizationId, world.orgId),
    orderBy: (t, { asc }) => [asc(t.createdAt)],
  });

const loadEntry = (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

async function push(world: World, action: "update" | "delete", data: object) {
  const deviceId = randomUUID();
  await db
    .insert(desktopDevices)
    .values({ id: deviceId, userId: world.userId, machineId: deviceId });
  const response = await desktopPush(
    new Request("http://localhost/api/desktop/sync/push", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await generateDeviceToken(world.userId, deviceId, "solo")}`,
      },
      body: JSON.stringify({
        entities: [
          {
            type: "time_entry",
            action,
            localId: "local-1",
            localUpdatedAt: new Date(Date.now() + 60_000).toISOString(),
            data,
          },
        ],
      }),
    }) as never,
  );
  const body = await response.json();
  if (body.errors?.length) throw new Error(JSON.stringify(body.errors));
}

const extension = (world: World) => ({
  api: deviceCaller("extension/2.6.0").extension,
  auth: { token: world.token, organizationId: world.orgId },
});

const cell = (world: World, hours: number) =>
  webCaller(world).enterprise.setTimesheetCell({
    projectId: world.projectId,
    date: TODAY,
    hours,
  });

interface Path {
  name: string;
  entry?: Partial<typeof timeEntries.$inferInsert>;
  run: (world: World, entry: Entry) => Promise<unknown>;
  diff?: Record<string, { from: unknown; to: unknown }>;
}

const toFive = { hours: { from: 2, to: 5 } };

const updates: Path[] = [
  {
    name: "time.update",
    run: (w, e) =>
      webCaller(w).time.update({
        id: e.id,
        data: {
          projectId: w.projectId,
          description: "Original",
          date: TODAY,
          hours: 5,
        },
      }),
    diff: toFive,
  },
  {
    name: "weekly timesheet cell",
    entry: { source: "timesheet" },
    run: (w) => cell(w, 5),
    diff: toFive,
  },
  {
    name: "browser extension",
    run: (w, e) => {
      const { api, auth } = extension(w);
      return api.updateTimeEntry({ ...auth, id: e.id, hours: 5, date: TODAY });
    },
    diff: toFive,
  },
  {
    name: "desktop sync",
    run: (w, e) => push(w, "update", { id: e.id, hours: "5" }),
    diff: toFive,
  },
  {
    name: "quick edit of hours",
    run: (w, e) => webCaller(w).time.quickUpdateHours({ id: e.id, hours: 5 }),
    diff: toFive,
  },
  {
    name: "quick edit of description",
    run: (w, e) =>
      webCaller(w).time.quickUpdateDescription({
        id: e.id,
        description: "Ny tekst",
      }),
    diff: { description: { from: "Original", to: "Ny tekst" } },
  },
  {
    name: "quick edit of the time range",
    run: (w, e) =>
      webCaller(w).time.quickUpdateTimeRange({
        id: e.id,
        startTime: `${TODAY}T08:00:00.000Z`,
        endTime: `${TODAY}T13:00:00.000Z`,
        hours: 5,
      }),
    diff: {
      ...toFive,
      startTime: { from: null, to: `${TODAY}T08:00:00.000Z` },
      endTime: { from: null, to: `${TODAY}T13:00:00.000Z` },
    },
  },
  {
    name: "move to a project",
    run: (w, e) =>
      webCaller(w).time.bulkMoveToProject({
        ids: [e.id],
        projectId: w.otherProjectId,
      }),
  },
  {
    name: "remove from project",
    run: (w, e) => webCaller(w).time.bulkRemoveFromProject({ ids: [e.id] }),
  },
  {
    name: "delete the project",
    run: (w) =>
      webCaller(w).projects.permanentDelete({
        id: w.projectId,
        confirmName: "Projekt A",
      }),
  },
];

const deletions: Path[] = [
  {
    name: "time.delete",
    run: (w, e) => webCaller(w).time.delete({ id: e.id }),
  },
  {
    name: "time.bulkDelete",
    run: (w, e) => webCaller(w).time.bulkDelete({ ids: [e.id] }),
  },
  {
    name: "weekly timesheet cell",
    entry: { source: "timesheet" },
    run: (w) => cell(w, 0),
  },
  {
    name: "browser extension",
    run: (w, e) => {
      const { api, auth } = extension(w);
      return api.deleteTimeEntry({ ...auth, id: e.id });
    },
  },
  {
    name: "desktop sync",
    run: (w, e) => push(w, "delete", { id: e.id }),
  },
  {
    name: "delete the client",
    run: (w) => webCaller(w).clients.bulkDelete({ ids: [w.clientId] }),
  },
];

/** Makes every audit insert for one organisation fail, as a broken log would. */
async function withFailingAudit(orgId: string, run: () => Promise<unknown>) {
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION test_audit_fail() RETURNS trigger AS $$
    BEGIN
      IF NEW.organization_id = TG_ARGV[0] THEN
        RAISE EXCEPTION 'audit unavailable';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await db.execute(
    sql.raw(
      `CREATE TRIGGER test_audit_fail BEFORE INSERT ON org_audit_logs FOR EACH ROW EXECUTE FUNCTION test_audit_fail('${orgId}')`,
    ),
  );
  try {
    await run();
  } finally {
    await db.execute(sql`DROP TRIGGER test_audit_fail ON org_audit_logs`);
    await db.execute(sql`DROP FUNCTION test_audit_fail()`);
  }
}

describe.skipIf(process.env.TT_DB_TESTS !== "1")("time entry audit log", () => {
  it.each(updates)("logs the change: $name", async ({ entry, run, diff }) => {
    const world = await seedWorld();
    const before = await seedEntry(world, entry);
    await run(world, before);
    const after = await loadEntry(before.id);
    const rows = await auditRows(world);

    const updated = rows.filter((r) => r.action === "time_entry_updated");
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      actorId: world.userId,
      targetUserId: world.userId,
      metadata: { entryId: before.id },
    });
    const logged = (updated[0].metadata as { diff: Path["diff"] }).diff;
    if (diff) {
      expect(logged).toEqual(diff);
    } else {
      expect(logged?.projectId).toEqual({
        from: world.projectId,
        to: after?.projectId ?? null,
      });
      expect(after?.projectId).not.toBe(world.projectId);
    }
  });

  it.each(deletions)("logs the deletion: $name", async ({ entry, run }) => {
    const world = await seedWorld();
    const before = await seedEntry(world, entry);
    await run(world, before);
    expect(await loadEntry(before.id)).toBeUndefined();

    const rows = (await auditRows(world)).filter((r) =>
      r.action.startsWith("time_entr"),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "time_entry_deleted",
      actorId: world.userId,
      targetUserId: world.userId,
      metadata: {
        entryId: before.id,
        hours: 2,
        description: "Original",
        projectId: world.projectId,
      },
    });
  });

  it("keeps the values of every entry in a bulk deletion", async () => {
    const world = await seedWorld();
    const a = await seedEntry(world);
    const b = await seedEntry(world, { hours: "3.5" });
    await webCaller(world).time.bulkDelete({ ids: [a.id, b.id] });
    const [row] = await auditRows(world);
    expect(row).toMatchObject({
      action: "time_entries_bulk_deleted",
      metadata: { count: 2 },
    });
    const { entries } = row.metadata as { entries: object[] };
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryId: a.id, hours: 2 }),
        expect.objectContaining({ entryId: b.id, hours: 3.5 }),
      ]),
    );
  });

  it("logs a break deduction carried to an earlier entry at check-out", async () => {
    const world = await seedWorld();
    await db
      .update(organizations)
      .set({ breakMinutesPerDay: 30, breakPolicy: "unpaid_excluded" })
      .where(eq(organizations.id, world.orgId));
    // Midt på dagen, så begge stemplinger ligger på samme danske dato
    const now = new Date().setUTCHours(14, 0, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"], now });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const earlier = await seedEntry(world, {
      projectId: null,
      hours: "5.9",
      source: "checkin",
    });
    await db.insert(checkIns).values([
      {
        userId: world.userId,
        organizationId: world.orgId,
        checkedInAt: new Date(now - 6.4 * 3_600_000),
        checkedOutAt: new Date(now - 0.5 * 3_600_000),
        timeEntryId: earlier.id,
      },
      {
        userId: world.userId,
        organizationId: world.orgId,
        checkedInAt: new Date(now - 0.2 * 3_600_000),
      },
    ] as never);

    await webCaller(world).enterprise.checkOut();

    const hours = Number((await loadEntry(earlier.id))?.hours);
    expect(hours).toBeLessThan(5.9);
    expect(await auditRows(world)).toMatchObject([
      {
        action: "time_entry_updated",
        actorId: world.userId,
        metadata: {
          entryId: earlier.id,
          reason: "break_deduction",
          diff: { hours: { from: 5.9, to: hours } },
        },
      },
    ]);
  });

  it("writes nothing when a save changes nothing", async () => {
    const world = await seedWorld();
    const entry = await seedEntry(world, { source: "timesheet" });
    const { api, auth } = extension(world);
    await api.updateTimeEntry({ ...auth, id: entry.id, hours: 2, date: TODAY });
    await cell(world, 2);
    await push(world, "update", { id: entry.id, hours: "2.00" });
    await webCaller(world).time.quickUpdateHours({ id: entry.id, hours: 2 });
    expect(await auditRows(world)).toEqual([]);
  });

  it.each([...updates, ...deletions])(
    "rolls the change back when it cannot be logged: $name",
    async ({ entry, run }) => {
      const world = await seedWorld();
      const before = await seedEntry(world, entry);
      await withFailingAudit(world.orgId, async () => {
        await expect(run(world, before)).rejects.toThrow();
      });
      expect(await loadEntry(before.id)).toMatchObject({
        hours: before.hours,
        description: before.description,
        projectId: before.projectId,
      });
      expect(
        await db.query.orgAuditLogs.findFirst({
          where: and(
            eq(orgAuditLogs.organizationId, world.orgId),
            eq(orgAuditLogs.action, "time_entry_updated"),
          ),
        }),
      ).toBeUndefined();
    },
  );
});
