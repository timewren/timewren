/**
 * Rolleadgang pr. modul og begrænset kundeadgang skal gælde på alle veje til
 * de samme data, ikke kun på listerne.
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  activityLogs,
  clients,
  outgoingWebhooks,
  rateHistory,
  rolePermissions,
  scheduledRateChanges,
  tasks,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedInvoice, seedPackage, seedProject } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";

async function setLevel(
  owner: Account,
  accessLevel: "none" | "read",
  modules: string[],
) {
  for (const moduleKey of modules) {
    await db.insert(rolePermissions).values({
      organizationId: owner.orgId,
      roleName: "member",
      moduleKey,
      accessLevel,
    } as never);
  }
}

describe.skipIf(!enabled)("rolleadgang pr. modul", () => {
  it("læseadgang giver ikke lov til at rette kunder, projekter og satser", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner);
    const project = await seedProject(owner, client.id);
    await setLevel(owner, "read", ["clients", "projects"]);
    const caller = webCaller(member);
    const denied = { code: "FORBIDDEN" };
    await expect(
      caller.clients.create({ name: "Ny kunde" } as never),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.clients.update({
        id: client.id,
        data: { name: "Kunde", defaultHourlyRate: "1.00" } as never,
      }),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.projects.create({ name: "Nyt projekt" } as never),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.projects.updateStatus({ id: project.id, status: "archived" }),
    ).rejects.toMatchObject(denied);
    await expect(
      caller.scheduledRates.create({
        clientId: client.id,
        newRate: "1.00",
        effectiveDate: "2027-01-01",
      }),
    ).rejects.toMatchObject(denied);
    // Uden rolleregler er skrivning stadig tilladt
    const free = await seedAccount();
    const freeMember = await seedMember(free);
    await webCaller(freeMember).clients.create({ name: "Kunde B" } as never);
  });

  it("søgning, aktivitet og cashflow viser ikke lukkede moduler", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner, { name: "Zebra ApS" });
    await seedInvoice(owner, client.id, { invoiceNumber: "ZEBRA-1" });
    await seedPackage(owner, client.id, { name: "Zebrakort" });
    await db.insert(activityLogs).values({
      userId: owner.userId,
      organizationId: owner.orgId,
      entityType: "invoice",
      entityId: client.id,
      entityName: "ZEBRA-1",
      action: "create",
    } as never);
    await setLevel(owner, "none", ["invoices", "klippekort"]);
    const caller = webCaller(member);

    const found = await caller.search.global({ query: "zebra" });
    expect(found.clients).toHaveLength(1);
    expect(found.invoices).toHaveLength(0);
    expect(found.prepaid).toHaveLength(0);
    expect(await caller.activity.list({})).toHaveLength(0);
    const recent = await caller.user.getRecentActivity({} as never);
    expect(recent.filter((a) => a.type === "invoice")).toHaveLength(0);
    await expect(caller.cashflow.getCashflowForecast()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    const ownerFound = await webCaller(owner).search.global({ query: "zebra" });
    expect(ownerFound.invoices).toHaveLength(1);
    expect(ownerFound.prepaid).toHaveLength(1);
    expect(await webCaller(owner).activity.list({})).toHaveLength(1);
  });

  it("kun org-admins ser webhooks og deres leverancer", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const [hook] = await db
      .insert(outgoingWebhooks)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        name: "Hook",
        url: "https://hooks.example.test/hemmelig",
        secret: "syntetisk-hemmelighed",
        eventTypes: ["invoice.created"],
      } as never)
      .returning();
    const caller = webCaller(member).webhooks;
    await expect(caller.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.getById({ id: hook.id })).rejects.toThrow();
    await expect(
      caller.getDeliveries({ webhookId: hook.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await webCaller(owner).webhooks.list()).toHaveLength(1);
  });
});

describe.skipIf(!enabled)("begrænset kundeadgang", () => {
  it("gælder også søgning, projekter, opgaver, satser og ændringer", async () => {
    const owner = await seedAccount();
    const open = await seedClient(owner, { name: "Aaben kunde" });
    const closed = await seedClient(owner, { name: "Lukket kunde" });
    const project = await seedProject(owner, closed.id, {
      name: "Lukket projekt",
      fixedPrice: "1000.00",
      hourlyRate: "100.00",
    });
    await seedProject(owner, null, { name: "Internt projekt" });
    const member = await seedMember(owner, { clientIds: [open.id] });
    const [task] = await db
      .insert(tasks)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        title: "Lukket opgave",
        projectId: project.id,
      } as never)
      .returning();
    await db.insert(rateHistory).values({
      userId: owner.userId,
      organizationId: owner.orgId,
      clientId: closed.id,
      newRate: "900.00",
      rateType: "client",
      effectiveDate: new Date(),
    } as never);
    const [change] = await db
      .insert(scheduledRateChanges)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        clientId: closed.id,
        newRate: "950.00",
        effectiveDate: "2027-01-01",
      } as never)
      .returning();
    const caller = webCaller(member);

    const found = await caller.search.global({ query: "lukket" });
    expect(found.clients).toHaveLength(0);
    expect(found.projects).toHaveLength(0);
    expect(found.tasks).toHaveLength(0);
    const internal = await caller.search.global({ query: "internt" });
    expect(internal.projects).toHaveLength(1);

    const names = (await caller.projects.healthStatus()).map((p) => p.name);
    expect(names).toEqual(["Internt projekt"]);
    await expect(caller.tasks.getById({ id: task.id })).rejects.toThrow();
    await expect(
      caller.rateHistory.getHistory({ clientId: closed.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.scheduledRates.get({ id: change.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.clients.archive({ id: closed.id })).rejects.toThrow();
    await expect(
      caller.projects.updateStatus({ id: project.id, status: "archived" }),
    ).rejects.toThrow();
    await expect(
      caller.tags.setForClient({ clientId: closed.id, tagIds: [] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const untouched = await db.query.clients.findFirst({
      where: and(eq(clients.id, closed.id), eq(clients.isArchived, false)),
    });
    expect(untouched).toBeDefined();

    // Ejeren ser stadig det hele
    const all = await webCaller(owner).search.global({ query: "lukket" });
    expect(all.clients).toHaveLength(1);
    expect(all.projects).toHaveLength(1);
    expect(all.tasks).toHaveLength(1);
  });

  it("gælder på alle opgavevisninger, vedhæftninger og kommentarer", async () => {
    const owner = await seedAccount();
    const open = await seedClient(owner, { name: "Aaben kunde" });
    const closed = await seedClient(owner, { name: "Lukket kunde" });
    const member = await seedMember(owner, { clientIds: [open.id] });
    const day = 24 * 60 * 60 * 1000;
    const soon = new Date(Date.now() + 2 * day);
    const late = new Date(Date.now() - 2 * day);
    const row = (title: string, clientId: string, deadline: Date) => ({
      userId: owner.userId,
      organizationId: owner.orgId,
      title,
      clientId,
      deadline,
      sourceType: "email",
      aiConfidence: "0.10",
    });
    const [closedTask] = await db
      .insert(tasks)
      .values([
        row("Lukket kommende", closed.id, soon),
        row("Lukket overskredet", closed.id, late),
        row("Aaben kommende", open.id, soon),
        row("Aaben overskredet", open.id, late),
      ] as never)
      .returning();
    const taskId = closedTask.id;

    const views = async (account: Account) => {
      const caller = webCaller(account);
      const titles = (rows: { title: string }[]) =>
        rows.map((t) => t.title).sort();
      return {
        total: (await caller.tasks.getStats()).total,
        upcoming: titles(await caller.tasks.getUpcoming()),
        overdue: titles(await caller.tasks.getOverdue()),
        focus: titles(await caller.tasks.getTodaysFocus()),
        recentEmail: titles(await caller.emailTasks.getRecentEmailTasks({})),
        review: titles(await caller.emailTasks.getTasksNeedingReview({})),
      };
    };
    const openTitles = ["Aaben kommende", "Aaben overskredet"];
    expect.soft(await views(member)).toEqual({
      total: 2,
      upcoming: ["Aaben kommende"],
      overdue: ["Aaben overskredet"],
      focus: openTitles,
      recentEmail: openTitles,
      review: openTitles,
    });
    const denied = { code: "NOT_FOUND" };
    const { tasks: taskCaller, taskComments } = webCaller(member);
    await expect
      .soft(taskCaller.getForTime({ id: taskId }))
      .rejects.toMatchObject(denied);
    await expect
      .soft(taskCaller.listAttachments({ taskId }))
      .rejects.toMatchObject(denied);
    await expect
      .soft(taskComments.list({ taskId }))
      .rejects.toMatchObject(denied);

    // Ejeren ser stadig alle fire
    const all = await views(owner);
    expect(all.total).toBe(4);
    expect(all.focus).toHaveLength(4);
    expect(all.recentEmail).toHaveLength(4);
    expect(await webCaller(owner).taskComments.list({ taskId })).toEqual([]);
  });

  it("opgaver fra mail og kommentarer følger rollens adgang til opgaver", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const [task] = await db
      .insert(tasks)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        title: "Fra mail",
        sourceType: "email",
      } as never)
      .returning();
    await setLevel(owner, "none", ["tasks"]);
    const { emailTasks, taskComments } = webCaller(member);
    const denied = { code: "FORBIDDEN" };
    await expect
      .soft(emailTasks.getRecentEmailTasks({}))
      .rejects.toMatchObject(denied);
    await expect
      .soft(emailTasks.getTasksNeedingReview({}))
      .rejects.toMatchObject(denied);
    await expect
      .soft(taskComments.list({ taskId: task.id }))
      .rejects.toMatchObject(denied);
  });
});
