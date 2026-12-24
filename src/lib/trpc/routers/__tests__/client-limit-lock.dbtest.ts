/**
 * A client created or restored by hand uses the same lock as the importers on
 * the free plan, so together they cannot pass the limit.
 *
 * Runs only with TT_DB_TESTS=1.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { PRIVAT_MAX_ACTIVE_CLIENTS } from "@/lib/billing/plan-limits";
import { db } from "@/lib/db";
import { clients, desktopDevices } from "@/lib/db/schema";
import { lockClientCapacity } from "@/lib/imports/client-capacity";
import { appCodeOf } from "@/lib/trpc/app-code";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";
import { seedClient } from "./db-seed";

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
});

const enabled = process.env.TT_DB_TESTS === "1";

const activeClients = (acc: Account) =>
  db.$count(
    clients,
    and(eq(clients.organizationId, acc.orgId), eq(clients.isArchived, false)),
  );

/**
 * Run `add` while an import holds the lock and has created one client that is
 * not committed. The import commits once `add` waits, or did not wait at all.
 * `archiveId` is a client that is archived in the same transaction.
 */
async function duringImport<T>(
  acc: Account,
  add: () => Promise<T>,
  archiveId?: string,
) {
  let settled = false;
  const { running } = await db.transaction(async (tx) => {
    await lockClientCapacity(tx, {
      planTier: "free",
      orgId: acc.orgId,
      userId: acc.userId,
    });
    await tx.insert(clients).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Fra importen",
    });
    if (archiveId) {
      await tx
        .update(clients)
        .set({ isArchived: true })
        .where(eq(clients.id, archiveId));
    }
    const running = add()
      .then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error }),
      )
      .finally(() => {
        settled = true;
      });
    await vi.waitUntil(
      async () => {
        if (settled) return true;
        const waiting = await db.execute(
          // The advisory lock, or the row of a client the transaction changed
          sql`SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return waiting.length > 0;
      },
      { timeout: 30_000, interval: 20 },
    );
    return { running };
  });
  return running;
}

/**
 * Restore the same client twice at once: both calls have seen it as archived
 * before the first of them restores it.
 */
async function restoreTwice(
  acc: Account,
  id: string,
  restore: () => Promise<unknown>,
) {
  const { running } = await db.transaction(async (tx) => {
    await lockClientCapacity(tx, {
      planTier: "free",
      orgId: acc.orgId,
      userId: acc.userId,
    });
    await tx
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.id, id))
      .for("update");
    const running = Promise.allSettled([restore(), restore()]);
    await vi.waitUntil(
      async () => {
        const waiting = await db.execute(
          sql`SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return waiting.length === 2;
      },
      { timeout: 30_000, interval: 20 },
    );
    return { running };
  });
  return running;
}

const createInApp = {
  action: "create",
  localId: "kunde",
  data: { name: "Fra appen" },
};
const updateInApp = (id: string, data: Record<string, unknown>) => ({
  action: "update",
  localId: id,
  data: { id, ...data },
});

async function pushClient(
  acc: Account,
  entity: Record<string, unknown> = createInApp,
) {
  const { generateDeviceToken } = await import("@/lib/desktop-auth");
  const { POST } = await import("@/app/api/desktop/sync/push/route");
  const deviceId = randomUUID();
  await db.insert(desktopDevices).values({
    id: deviceId,
    userId: acc.userId,
    machineId: `machine-${deviceId}`,
  } as never);
  const token = await generateDeviceToken(acc.userId, deviceId, "solo");
  const response = await POST(
    new Request("http://localhost/api/desktop/sync/push", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-forwarded-for": "203.0.113.200",
      },
      body: JSON.stringify({
        entities: [{ type: "client", ...entity }],
      }),
    }),
  );
  return (await response.json()) as {
    accepted: unknown[];
    errors: Array<{ appCode?: string }>;
  };
}

describe.skipIf(!enabled)("the client limit during an import", () => {
  it("refuses a new client when the import took the last place", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const api = webCaller(acc).clients;
    const { error } = await duringImport(acc, () =>
      api.create({ name: "Fra hånden" }),
    );
    expect(appCodeOf(error)).toBe("PLAN_LIMIT_REACHED");
    expect(await activeClients(acc)).toBe(3);
  });

  it("creates the client when there is room for both", async () => {
    const acc = await seedAccount("free");
    await seedClient(acc, { name: "Et" });
    const api = webCaller(acc).clients;
    const { value } = await duringImport(acc, () =>
      api.create({ name: "Fra hånden" }),
    );
    expect(value).toMatchObject({ name: "Fra hånden" });
    expect(await activeClients(acc)).toBe(3);
  });

  it("refuses to restore a client when the import took the last place", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    const api = webCaller(acc).clients;
    const { error } = await duringImport(acc, () =>
      api.unarchive({ id: old.id }),
    );
    expect(appCodeOf(error)).toBe("PLAN_LIMIT_REACHED");
    expect(await activeClients(acc)).toBe(3);
  });

  it.each([
    ["free", 2],
    ["privat", PRIVAT_MAX_ACTIVE_CLIENTS - 1],
  ] as const)(
    "%s: restoring the same client twice at once uses one place",
    async (tier, others) => {
      const acc = await seedAccount(tier);
      for (let i = 0; i < others; i++) {
        await seedClient(acc, { name: `Kunde ${i}` });
      }
      const old = await seedClient(acc, { name: "Gammel", isArchived: true });
      const api = webCaller(acc).clients;
      const results = await restoreTwice(acc, old.id, () =>
        api.unarchive({ id: old.id }),
      );
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await activeClients(acc)).toBe(others + 1);
    },
  );

  it("the desktop app restoring the same client twice at once uses one place", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    const results = await restoreTwice(acc, old.id, async () => {
      const { errors } = await pushClient(
        acc,
        updateInApp(old.id, { isArchived: false }),
      );
      expect(errors).toEqual([]);
    });
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await activeClients(acc)).toBe(3);
  });

  it("refuses a client from the desktop app in the same way", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const { value } = await duringImport(acc, () => pushClient(acc));
    expect(value?.accepted).toEqual([]);
    expect(value?.errors).toHaveLength(1);
    expect(await activeClients(acc)).toBe(3);
  });

  it("refuses to restore a client from the desktop app in the same way", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    const { value } = await duringImport(acc, () =>
      pushClient(
        acc,
        updateInApp(old.id, { name: "Nyt navn", isArchived: false }),
      ),
    );
    // The app keeps a refused row in its queue by localId, so the new name is
    // neither saved nor reported as saved
    expect(value?.accepted).toEqual([]);
    expect(value?.errors).toMatchObject([
      { localId: old.id, appCode: "PLAN_LIMIT_REACHED" },
    ]);
    const kept = await db.query.clients.findFirst({
      where: eq(clients.id, old.id),
    });
    expect(kept).toMatchObject({ name: "Gammel", isArchived: true });
    expect(await activeClients(acc)).toBe(3);
  });

  it("refuses a rename that would restore a client archived meanwhile", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const third = await seedClient(acc, { name: "Tre" });
    const { value } = await duringImport(
      acc,
      () =>
        pushClient(
          acc,
          updateInApp(third.id, { name: "Nyt navn", isArchived: false }),
        ),
      third.id,
    );
    expect(value?.errors).toMatchObject([
      { localId: third.id, appCode: "PLAN_LIMIT_REACHED" },
    ]);
    expect(await activeClients(acc)).toBe(3);
  });

  it("restores a client from the desktop app on a full Privat plan", async () => {
    const acc = await seedAccount("privat");
    for (let i = 0; i < PRIVAT_MAX_ACTIVE_CLIENTS; i++) {
      await seedClient(acc, { name: `Kunde ${i}` });
    }
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    const { errors } = await pushClient(
      acc,
      updateInApp(old.id, { isArchived: false }),
    );
    expect(errors).toEqual([]);
    expect(await activeClients(acc)).toBe(PRIVAT_MAX_ACTIVE_CLIENTS + 1);
  });

  it("restores a client from the desktop app when there is room", async () => {
    const acc = await seedAccount("free");
    await seedClient(acc, { name: "Et" });
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    const { errors } = await pushClient(
      acc,
      updateInApp(old.id, { isArchived: false }),
    );
    expect(errors).toEqual([]);
    expect(await activeClients(acc)).toBe(2);
  });

  it("still saves other changes from the desktop app on a full account", async () => {
    const acc = await seedAccount("free");
    const active = await seedClient(acc, { name: "Et" });
    for (const name of ["To", "Tre"]) await seedClient(acc, { name });
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    // The app sends isArchived along when only the name changed
    for (const [id, isArchived] of [
      [active.id, false],
      [old.id, true],
    ] as const) {
      const { errors } = await pushClient(
        acc,
        updateInApp(id, { name: "Nyt navn", isArchived }),
      );
      expect(errors).toEqual([]);
    }
    const renamed = and(
      eq(clients.organizationId, acc.orgId),
      eq(clients.name, "Nyt navn"),
    );
    expect(await db.$count(clients, renamed)).toBe(2);
    expect(await activeClients(acc)).toBe(3);
  });

  it("two clients created at once use one place", async () => {
    const acc = await seedAccount("free");
    for (const name of ["Et", "To"]) await seedClient(acc, { name });
    const api = webCaller(acc).clients;
    const results = await Promise.allSettled(
      ["Ny A", "Ny B", "Ny C"].map((name) => api.create({ name })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await activeClients(acc)).toBe(3);
  });

  it("does not wait on a paid plan", async () => {
    const acc = await seedAccount("solo");
    const old = await seedClient(acc, { name: "Gammel", isArchived: true });
    const inApp = await seedClient(acc, { name: "I appen", isArchived: true });
    const api = webCaller(acc).clients;
    const free = {
      planTier: "free",
      orgId: acc.orgId,
      userId: acc.userId,
    };
    // All finish while the lock is held; waiting would time out here
    await db.transaction(async (tx) => {
      await lockClientCapacity(tx, free);
      await api.create({ name: "Ny" });
      await api.unarchive({ id: old.id });
      const { errors } = await pushClient(
        acc,
        updateInApp(inApp.id, { isArchived: false }),
      );
      expect(errors).toEqual([]);
    });
    expect(await activeClients(acc)).toBe(3);
  }, 30_000);
});
