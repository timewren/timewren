/**
 * The client limit on the free plan in the TimeOps import: refused when it is
 * started, and again by the worker, which then creates nothing at all.
 *
 * Runs only with TT_DB_TESTS=1.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, imports, projects, tags, timeEntries } from "@/lib/db/schema";
import { appCodeOf } from "@/lib/trpc/app-code";
import { seedClient } from "@/lib/trpc/routers/__tests__/db-seed";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: () => unknown) => handler,
}));
const mail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/import-notification", () => ({
  sendImportCompleteEmail: mail,
}));
const entries = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("@/lib/integrations/timeops", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/timeops")>()),
  createTimeOpsClient: () => ({
    listRegistrations: async () => ({ items: entries.list }),
  }),
}));

import { GET } from "./route";

const work = () =>
  (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request("https://example.test"),
  );

/** Client n has project n0 with one entry; "Gammel 1" matches an old client. */
async function seedImport(acc: Account, newClients: number, status: string) {
  const old = await seedClient(acc, { name: "Gammel 1" });
  const ids = Array.from({ length: newClients }, (_, i) => i + 1);
  entries.list = [0, ...ids].map((n) => ({
    id: n,
    projectId: n * 10,
    description: "Møde",
    startedAt: "2026-03-10T08:00:00.000Z",
    stoppedAt: "2026-03-10T10:00:00.000Z",
    billable: true,
    tags: [],
  }));
  const client = (n: number, name: string, conflict: unknown) => ({
    sourceId: String(n),
    name,
    vatNumber: null,
    defaultRate: null,
    conflict,
  });
  const [row] = await db
    .insert(imports)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      source: "timeops",
      status,
      credentials: encrypt(JSON.stringify({ apiKey: "k" })),
      // Above 50 the worker is not started straight away
      totalEntries: 60,
      previewData: {
        tags: [{ sourceId: "1", text: "Mærke" }],
        clients: [
          client(0, "Gammel 1", {
            existingClientId: old.id,
            existingName: "Gammel 1",
          }),
          ...ids.map((n) => client(n, `Ny ${n}`, null)),
        ],
        projects: [0, ...ids].map((n) => ({
          sourceId: String(n * 10),
          name: "Web",
          sourceCustomerId: String(n),
          rate: null,
          finishedAt: null,
          conflict: null,
        })),
        dateRange: null,
      },
      conflictResolutions: { clients: { "0": "merge" }, projects: {} },
    } as never)
    .returning();
  return row.id;
}
const rowsOf = async (acc: Account) => ({
  clients: await db.$count(clients, eq(clients.organizationId, acc.orgId)),
  projects: await db.$count(projects, eq(projects.organizationId, acc.orgId)),
  entries: await db.$count(
    timeEntries,
    eq(timeEntries.organizationId, acc.orgId),
  ),
  tags: await db.$count(tags, eq(tags.organizationId, acc.orgId)),
});
const read = (id: string) =>
  db.query.imports.findFirst({ where: eq(imports.id, id) });

describe.skipIf(!enabled)("client limit in the TimeOps import", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mail.mockClear();
  });

  it("refuses to start over the limit, and imports the chosen clients", async () => {
    const acc = await seedAccount("free");
    const importId = await seedImport(acc, 3, "preview_ready");
    const api = webCaller(acc).imports;
    expect(await api.getPreview({ importId })).toMatchObject({
      capacity: { limit: 3, active: 1, remaining: 2 },
    });
    const start = (choice: Record<string, "merge" | "omit" | "create_new">) =>
      api.startImport({
        importId,
        conflictResolutions: { clients: choice, projects: {} },
      });
    const tooMany: Parameters<typeof start>[0][] = [
      { "0": "merge" },
      { "0": "create_new", "1": "omit" },
    ];
    for (const choice of tooMany) {
      const err = await start(choice).catch((e) => e);
      expect(appCodeOf(err)).toBe("PLAN_LIMIT_REACHED");
    }
    expect((await read(importId))?.status).toBe("preview_ready");

    await start({ "0": "merge", "2": "omit" });
    await work();
    const done = await read(importId);
    expect(done).toMatchObject({
      status: "completed",
      errors: [],
      processedEntries: 4,
      importedEntries: 3,
      results: {
        clients: { imported: 2, merged: 1 },
        omittedClients: [{ name: "Ny 2", projects: 1, timeEntries: 1 }],
      },
    });
    expect(await rowsOf(acc)).toEqual({
      clients: 3,
      projects: 3,
      entries: 3,
      tags: 1,
    });
    expect(mail).toHaveBeenCalledWith(
      expect.objectContaining({ omittedEntries: 1 }),
    );
  });

  it("creates nothing when the places were taken before the worker ran", async () => {
    const acc = await seedAccount("free");
    const importId = await seedImport(acc, 2, "running");
    await seedClient(acc, { name: "Kom imellem" });
    await work();
    const failed = await read(importId);
    expect(failed?.status).toBe("failed");
    expect(failed?.errors).toEqual([
      expect.objectContaining({
        upgradeUrl: expect.stringMatching(
          /\/dashboard\/settings\/subscription$/,
        ),
      }),
    ]);
    expect(await rowsOf(acc)).toEqual({
      clients: 2,
      projects: 0,
      entries: 0,
      tags: 0,
    });
  });

  it("two simultaneous imports stay within the limit", async () => {
    const acc = await seedAccount("free");
    const first = await seedImport(acc, 1, "running");
    const second = await seedImport(acc, 1, "running");
    await Promise.all([work(), work()]);
    const states = [await read(first), await read(second)].map(
      (r) => r?.status,
    );
    expect(states.sort()).toEqual(["completed", "failed"]);
    expect((await rowsOf(acc)).clients).toBe(3);
  });

  it("keeps entries without a project when there is no room for their client", async () => {
    const acc = await seedAccount("free");
    const importId = await seedImport(acc, 2, "running");
    entries.list = [{ ...(entries.list[0] as object), projectId: null }];
    await work();
    expect((await read(importId))?.status).toBe("completed");
    const [entry] = await db
      .select()
      .from(timeEntries)
      .where(eq(timeEntries.organizationId, acc.orgId));
    expect(entry).toMatchObject({ clientId: null });
    expect(entry.projectId).not.toBeNull();
    expect((await rowsOf(acc)).clients).toBe(3);
  });

  it("imports only time without a project when every client is left out", async () => {
    const acc = await seedAccount("free");
    const importId = await seedImport(acc, 2, "preview_ready");
    for (const name of ["To", "Tre"]) await seedClient(acc, { name });
    entries.list.push({
      ...(entries.list[0] as object),
      id: 99,
      projectId: null,
    });
    await webCaller(acc).imports.startImport({
      importId,
      conflictResolutions: {
        clients: { "0": "omit", "1": "omit", "2": "omit" },
        projects: {},
      },
    });
    await work();
    expect(await read(importId)).toMatchObject({
      status: "completed",
      errors: [],
      importedEntries: 1,
    });
    expect(await rowsOf(acc)).toMatchObject({
      clients: 3,
      projects: 1,
      entries: 1,
    });
  });

  it("has no limit on a paid plan", async () => {
    const acc = await seedAccount("solo");
    const importId = await seedImport(acc, 6, "running");
    await work();
    expect((await read(importId))?.status).toBe("completed");
    expect(await rowsOf(acc)).toMatchObject({ clients: 7, entries: 7 });
  });
});
