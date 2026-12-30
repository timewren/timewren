/**
 * Poster fra browserudvidelsen og desktop-synk følger de samme regler som
 * time.create og time.update: sats, godkendelse, låste uger, rolle og kunde.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  desktopDevices,
  invoices,
  prepaidPackages,
  rolePermissions,
  timeEntries,
  timesheetWeeks,
  users,
} from "@/lib/db/schema";
import {
  seedClient,
  seedEntry,
  seedInvoice,
  seedPackage,
  seedProject,
} from "@/lib/trpc/routers/__tests__/db-seed";
import {
  type Account,
  deviceCaller,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const device = vi.hoisted(() => ({ userId: "", deviceId: "" }));
vi.mock("@/lib/desktop-auth", () => ({
  authenticateDevice: async () => ({ ...device }),
  deviceAuthErrorResponse: () => null,
}));

import { POST } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = "2026-03-10";

async function push(account: Account, entity: Record<string, unknown>) {
  const [row] = await db
    .insert(desktopDevices)
    .values({
      userId: account.userId,
      machineId: crypto.randomUUID(),
    } as never)
    .returning();
  Object.assign(device, { userId: account.userId, deviceId: row.id });
  const res = await POST(
    new Request("https://example.test/api/desktop/sync/push", {
      method: "POST",
      headers: { "x-forwarded-for": crypto.randomUUID() },
      body: JSON.stringify({ entities: [{ localId: "l1", ...entity }] }),
    }),
  );
  return (await res.json()) as {
    accepted: { remoteId: string }[];
    errors: { error: string }[];
  };
}

const loadEntry = (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

async function approveWeek(account: Account) {
  await db.insert(timesheetWeeks).values({
    userId: account.userId,
    organizationId: account.orgId,
    weekStart: "2026-03-09",
    status: "approved",
  });
}

// Nogle databaser afviser et forfald før fakturadatoen (check_invoice_dates)
describe.skipIf(!enabled)("datoer på fakturakladder fra desktop", () => {
  const midnight = new Date(`${DAY}T00:00:00Z`);
  const afternoon = `${DAY}T14:00:00.000Z`;
  const loadDates = (id: string) =>
    db.query.invoices.findFirst({
      where: eq(invoices.id, id),
      columns: { issueDate: true, dueDate: true },
    });

  it("en ny kladde gemmes uden klokkeslæt og kan forfalde samme dag", async () => {
    const account = await seedAccount();
    const client = await seedClient(account);
    const pushed = await push(account, {
      type: "invoice_draft",
      action: "create",
      data: { clientId: client.id, issueDate: afternoon, dueDate: DAY },
    });
    expect(pushed.errors).toEqual([]);
    expect(await loadDates(pushed.accepted[0].remoteId)).toEqual({
      issueDate: midnight,
      dueDate: midnight,
    });
  });

  it.each([
    {
      name: "forfaldet på en kladde med klokkeslæt i fakturadatoen",
      stored: { issueDate: new Date(afternoon), dueDate: null },
      data: { dueDate: DAY },
    },
    {
      name: "fakturadatoen, når forfaldet er samme dag",
      stored: {
        issueDate: new Date("2026-03-01T00:00:00Z"),
        dueDate: midnight,
      },
      data: { issueDate: afternoon },
    },
  ])("en rettelse af $name", async ({ stored, data }) => {
    const account = await seedAccount();
    const client = await seedClient(account);
    const draft = await seedInvoice(account, client.id, {
      status: "draft",
      ...stored,
    });
    const pushed = await push(account, {
      type: "invoice_draft",
      action: "update",
      data: { id: draft.id, ...data },
    });
    expect(pushed.errors).toEqual([]);
    expect(await loadDates(draft.id)).toEqual({
      issueDate: midnight,
      dueDate: midnight,
    });
  });
});

describe.skipIf(!enabled)("poster fra udvidelse og desktop", () => {
  it("får timepris og godkendelsesstatus", async () => {
    const account = await seedAccount();
    const client = await seedClient(account, {
      defaultHourlyRate: "850.00",
      approvalWorkflow: "per_entry",
    });
    const fromExtension = await deviceCaller().extension.createTimeEntry({
      token: account.token,
      hours: 1,
      date: DAY,
      clientId: client.id,
      description: "Arbejde",
    } as never);
    const pushed = await push(account, {
      type: "time_entry",
      action: "create",
      data: {
        clientId: client.id,
        hours: "1.00",
        date: DAY,
        description: "Arbejde 2",
      },
    });
    expect(pushed.errors).toEqual([]);
    for (const id of [fromExtension.id, pushed.accepted[0].remoteId]) {
      expect(await loadEntry(id as string)).toMatchObject({
        billableRate: "850.00",
        approvalStatus: "pending",
      });
    }
  });

  it("flere timer på en godkendt post genåbner godkendelsen", async () => {
    const account = await seedAccount();
    const approved = { approvalStatus: "approved", approvedAt: new Date() };
    const a = await seedEntry(account, approved);
    const b = await seedEntry(account, approved);
    await deviceCaller().extension.updateTimeEntry({
      token: account.token,
      id: a.id,
      hours: 8,
      date: DAY,
    });
    const pushed = await push(account, {
      type: "time_entry",
      action: "update",
      data: { id: b.id, hours: "8.00" },
    });
    expect(pushed.errors).toEqual([]);
    for (const { id } of [a, b]) {
      expect(await loadEntry(id)).toMatchObject({
        hours: "8.00",
        approvalStatus: "pending",
        billableRate: "400.00",
      });
    }
  });

  it("udvidelsen kan ikke ændre en godkendt uge", async () => {
    const account = await seedAccount();
    const entry = await seedEntry(account);
    await approveWeek(account);
    const ext = deviceCaller().extension;
    const { token } = account;
    await expect(
      ext.updateTimeEntry({ token, id: entry.id, hours: 8, date: DAY }),
    ).rejects.toThrow();
    await expect(
      ext.deleteTimeEntry({ token, id: entry.id }),
    ).rejects.toThrow();
    await expect(
      ext.createTimeEntry({
        token,
        hours: 1,
        date: DAY,
        description: "Ny",
      } as never),
    ).rejects.toThrow();
    expect((await loadEntry(entry.id))?.hours).toBe("1.00");
  });

  it("en gentagelse fra offline-køen lykkes, efter ugen er låst", async () => {
    const account = await seedAccount();
    const ext = deviceCaller().extension;
    const entry = {
      token: account.token,
      hours: 1,
      date: DAY,
      description: "Arbejde",
      clientEntryId: crypto.randomUUID(),
    } as never;
    const first = await ext.createTimeEntry(entry);
    await approveWeek(account);
    expect((await ext.createTimeEntry(entry)).id).toBe(first.id);
  });

  it("et spærret medlem mister adgangen fra udvidelsen", async () => {
    const account = await seedAccount();
    const ext = deviceCaller().extension;
    await ext.getProjectsAndClients({ token: account.token });
    await db
      .update(users)
      .set({ banned: true })
      .where(eq(users.id, account.userId));
    await expect(
      ext.getProjectsAndClients({ token: account.token }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("udvidelsen viser kun kunder, medlemmet har adgang til", async () => {
    const owner = await seedAccount();
    const open = await seedClient(owner, { name: "Aaben" });
    const closed = await seedClient(owner, { name: "Lukket" });
    await seedProject(owner, closed.id, { urlPatterns: ["lukket.test"] });
    await seedPackage(owner, closed.id, {
      expiryDate: new Date("2099-01-01T00:00:00Z"),
    });
    const member = await seedMember(owner, { clientIds: [open.id] });
    const ext = deviceCaller().extension;
    const { token } = member;
    const lists = await ext.getProjectsAndClients({ token });
    expect(lists.clients.map((c) => c.id)).toEqual([open.id]);
    expect(lists.projects).toHaveLength(0);
    expect(
      JSON.stringify(await ext.getPrepaidPackages({ token })),
    ).not.toContain(closed.id);
    expect(JSON.stringify(await ext.getUrlPatterns({ token }))).not.toContain(
      "lukket.test",
    );
    await expect(
      ext.createTimeEntry({
        token,
        hours: 1,
        date: DAY,
        clientId: closed.id,
        description: "Arbejde",
      } as never),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("push kræver skriveadgang til klippekort og fakturaer", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner);
    const pkg = await seedPackage(member, client.id);
    const invoice = await seedInvoice(owner, client.id);
    for (const moduleKey of ["klippekort", "invoices"]) {
      await db.insert(rolePermissions).values({
        organizationId: owner.orgId,
        roleName: "member",
        moduleKey,
        accessLevel: "none",
      } as never);
    }
    const attempts = [
      {
        type: "klippekort",
        action: "update",
        data: { id: pkg.id, totalHours: "99.00" },
      },
      { type: "klippekort", action: "delete", data: { id: pkg.id } },
      {
        type: "invoice_line",
        action: "create",
        data: {
          invoiceId: invoice.id,
          description: "Linje",
          quantity: "1",
          unitPrice: "1.00",
        },
      },
      {
        type: "invoice_draft",
        action: "create",
        data: { clientId: client.id, issueDate: DAY },
      },
    ];
    for (const entity of attempts) {
      const result = await push(member, entity);
      expect(result.accepted, entity.type).toEqual([]);
      expect(result.errors[0]?.error).toMatch(/rolle/);
    }
    const kept = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, pkg.id),
    });
    expect(kept).toMatchObject({ totalHours: "10.00", isArchived: false });
  });

  it("et træk på klippekortet flytter updatedAt, så desktop henter det", async () => {
    const account = await seedAccount();
    const client = await seedClient(account);
    const old = new Date("2026-01-01T00:00:00Z");
    const pkg = await seedPackage(account, client.id, {
      createdAt: old,
      updatedAt: old,
    });
    await webCaller(account).time.create({
      clientId: client.id,
      hours: 2,
      date: DAY,
      description: "Arbejde",
      prepaidPackageId: pkg.id,
    } as never);
    const after = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, pkg.id),
    });
    expect(after?.remainingHours).toBe("8.00");
    expect(after?.updatedAt.getTime()).toBeGreaterThan(old.getTime());
  });

  it("en rettet post beholder sin sats, til kunden skiftes", async () => {
    const account = await seedAccount();
    const a = await seedClient(account, { defaultHourlyRate: "850.00" });
    const b = await seedClient(account, { defaultHourlyRate: "950.00" });
    const manual = { clientId: a.id, billableRate: "1200.00" };
    const viaExtension = await seedEntry(account, manual);
    const viaDesktop = await seedEntry(account, manual);
    const edit = async (data: { date: string; clientId?: string }) => {
      await deviceCaller().extension.updateTimeEntry({
        token: account.token,
        id: viaExtension.id,
        hours: 2,
        ...data,
      });
      const pushed = await push(account, {
        type: "time_entry",
        action: "update",
        data: { id: viaDesktop.id, hours: "2.00", ...data },
      });
      expect(pushed.errors).toEqual([]);
      return Promise.all(
        [viaExtension, viaDesktop].map(
          async ({ id }) => (await loadEntry(id))?.billableRate,
        ),
      );
    };
    expect(await edit({ date: "2026-03-11" })).toEqual(["1200.00", "1200.00"]);
    expect(await edit({ date: "2026-03-11", clientId: b.id })).toEqual([
      "950.00",
      "950.00",
    ]);
  });

  it("kortets aftalte overtræks-sats vinder på en rettet post", async () => {
    const account = await seedAccount();
    const client = await seedClient(account, { defaultHourlyRate: "650.00" });
    const entries = [];
    for (let i = 0; i < 2; i++) {
      const pkg = await seedPackage(account, client.id, {
        totalHours: "1.00",
        remainingHours: "1.00",
        overdraftPolicy: "invoice",
        overdraftRate: "900.00",
      });
      entries.push(
        await webCaller(account).time.create({
          clientId: client.id,
          hours: 1,
          date: DAY,
          description: `Arbejde ${i}`,
          prepaidPackageId: pkg.id,
        } as never),
      );
    }
    const [viaExtension, viaDesktop] = entries;
    await deviceCaller().extension.updateTimeEntry({
      token: account.token,
      id: viaExtension.id,
      hours: 3,
      date: DAY,
    });
    const pushed = await push(account, {
      type: "time_entry",
      action: "update",
      data: { id: viaDesktop.id, hours: "3.00" },
    });
    expect(pushed.errors).toEqual([]);
    for (const { id } of entries) {
      expect((await loadEntry(id))?.billableRate).toBe("900.00");
    }
  });

  it("et træk under en rettelse af kortet bliver ikke givet tilbage", async () => {
    const account = await seedAccount();
    const client = await seedClient(account);
    const pkg = await seedPackage(account, client.id);
    // Et træk på 4 timer er i gang, mens desktop sender et nyt timetal.
    let pushing: ReturnType<typeof push> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(prepaidPackages)
        .set({ usedHours: "4.00", remainingHours: "6.00" })
        .where(eq(prepaidPackages.id, pkg.id));
      pushing = push(account, {
        type: "klippekort",
        action: "update",
        data: { id: pkg.id, totalHours: "20.00" },
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect((await pushing)?.errors).toEqual([]);
    const after = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, pkg.id),
    });
    expect(after).toMatchObject({
      totalHours: "20.00",
      usedHours: "4.00",
      remainingHours: "16.00",
    });
  });
});
