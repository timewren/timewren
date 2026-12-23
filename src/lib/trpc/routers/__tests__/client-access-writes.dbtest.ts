/** Medlemmets kundeadgang gælder også, når opgaver og tid ændres. */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { rolePermissions, tasks, timerStates } from "@/lib/db/schema";
import {
  type Account,
  deviceCaller,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedProject } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";

const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "OK",
    (e: { code?: string }) => e.code,
  );

const taskById = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0];

async function world() {
  const owner = await seedAccount();
  const open = await seedClient(owner, { name: "Aaben" });
  const closed = await seedClient(owner, { name: "Lukket" });
  const openProject = await seedProject(owner, open.id);
  const closedProject = await seedProject(owner, closed.id);
  const member = await seedMember(owner, { clientIds: [open.id] });
  const seedTask = async (values: Partial<typeof tasks.$inferInsert>) =>
    (
      await db
        .insert(tasks)
        .values({
          userId: owner.userId,
          organizationId: owner.orgId,
          title: "Opgave",
          ...values,
        })
        .returning()
    )[0];
  return { owner, open, closed, openProject, closedProject, member, seedTask };
}

const laneOf = async (account: Account) =>
  (await webCaller(account).taskStatuses.listForContext({ projectId: null }))[0]
    .id;

describe.runIf(enabled)("kundeadgang ved ændring af opgaver", () => {
  it("afviser ændringer af en opgave på en skjult kunde", async () => {
    const { owner, closed, closedProject, member, seedTask } = await world();
    const statusId = await laneOf(owner);
    for (const ref of [
      { clientId: closed.id },
      { projectId: closedProject.id },
    ]) {
      const task = await seedTask({ ...ref, sourceType: "email" });
      const { id } = task;
      const { tasks: api, taskComments } = webCaller(member);
      const results = {
        update: await codeOf(api.update({ id, title: "Ny" })),
        move: await codeOf(api.move({ taskId: id, statusId })),
        reorder: await codeOf(
          api.reorder({ taskId: id, newStatus: "todo", newPosition: 0 }),
        ),
        markDone: await codeOf(api.markDone({ id })),
        reopen: await codeOf(api.reopen({ id })),
        setAssignee: await codeOf(
          api.setAssignee({ id, assignedToUserId: member.userId }),
        ),
        subtask: await codeOf(
          api.createSubtask({ parentTaskId: id, title: "Under" }),
        ),
        parent: await codeOf(api.create({ title: "Under", parentTaskId: id })),
        attachment: await codeOf(
          api.addAttachment({
            taskId: id,
            fileName: "a.png",
            contentType: "image/png",
            sizeBytes: 1,
            storageUrl: `/api/files/task-image/2026/12/${id}.png`,
          }),
        ),
        comment: await codeOf(
          taskComments.create({ taskId: id, content: {}, contentHtml: "x" }),
        ),
        delete: await codeOf(api.delete({ id })),
      };
      expect
        .soft(new Set(Object.values(results)), JSON.stringify(results))
        .toEqual(new Set(["NOT_FOUND"]));
      await api.bulkUpdate({ taskIds: [id], updates: { priority: "urgent" } });
      await api.bulkDelete({ taskIds: [id] });
      const request = {
        tasks: [{ id, expectedStatus: "backlog" as const }],
        resolution: "resolved" as const,
      };
      expect
        .soft(await codeOf(api.previewBulkResolution(request)))
        .toBe("CONFLICT");
      const preview =
        await webCaller(owner).tasks.previewBulkResolution(request);
      expect
        .soft(
          await codeOf(
            api.applyBulkResolution({ ...request, expectedHash: preview.hash }),
          ),
        )
        .toBe("CONFLICT");
      expect.soft(await taskById(id)).toEqual(task);
    }
  });

  it("afviser en skjult kunde eller dens projekt på en opgave", async () => {
    const { open, openProject, closed, closedProject, member, seedTask } =
      await world();
    const api = webCaller(member).tasks;
    const task = await seedTask({ clientId: open.id });
    for (const ref of [
      { clientId: closed.id },
      { projectId: closedProject.id },
    ]) {
      expect
        .soft([
          await codeOf(api.create({ title: "Ny", ...ref })),
          await codeOf(api.quickAdd({ text: "Ny", ...ref })),
          await codeOf(api.update({ id: task.id, ...ref })),
          await codeOf(api.bulkUpdate({ taskIds: [task.id], updates: ref })),
        ])
        .toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
    }
    const suggested = await seedTask({ aiSuggestedClient: closed.id });
    expect
      .soft(
        await codeOf(api.update({ id: suggested.id, acceptAiClient: true })),
      )
      .toBe("FORBIDDEN");

    const ref = { clientId: open.id, projectId: openProject.id };
    expect(await codeOf(api.create({ title: "Ny", ...ref }))).toBe("OK");
    expect(await codeOf(api.update({ id: task.id, ...ref }))).toBe("OK");
  });

  it("lader medlemmet arbejde på en tildelt opgave og slette med underopgaver", async () => {
    const { closed, open, member, seedTask } = await world();
    const api = webCaller(member).tasks;
    const assigned = await seedTask({
      clientId: closed.id,
      assignedToUserId: member.userId,
    });
    // Formularen sender opgavens uændrede kunde med
    const updated = await api.update({
      id: assigned.id,
      title: "Ny titel",
      clientId: closed.id,
    });
    expect(updated.title).toBe("Ny titel");

    const parent = await seedTask({ clientId: open.id });
    const child = await seedTask({
      clientId: closed.id,
      parentTaskId: parent.id,
    });
    await api.bulkDelete({ taskIds: [parent.id] });
    expect(await taskById(parent.id)).toBeUndefined();
    expect(await taskById(child.id)).toBeUndefined();
  });

  it("gælder kunde og feedback på opgaver fra mail", async () => {
    const { owner, open, closed, member, seedTask } = await world();
    const hidden = await seedTask({ clientId: closed.id, sourceType: "email" });
    const visible = await seedTask({ clientId: open.id, sourceType: "email" });
    const api = webCaller(member).emailTasks;
    expect
      .soft(
        await codeOf(
          api.updateCustomerMatch({ taskId: visible.id, clientId: closed.id }),
        ),
      )
      .toBe("FORBIDDEN");
    await api.updateCustomerMatch({ taskId: hidden.id, clientId: open.id });
    await api.markRelevanceFeedback({
      taskId: hidden.id,
      feedback: "irrelevant",
    });
    await api.markAsNotRelevant({ taskId: hidden.id, filterActions: [] });
    expect.soft(await taskById(hidden.id)).toEqual(hidden);

    await db.insert(rolePermissions).values({
      organizationId: owner.orgId,
      roleName: "member",
      moduleKey: "tasks",
      accessLevel: "none",
    } as never);
    const input = { taskId: visible.id };
    expect([
      await codeOf(api.updateCustomerMatch({ ...input, clientId: open.id })),
      await codeOf(
        api.markRelevanceFeedback({ ...input, feedback: "relevant" }),
      ),
      await codeOf(api.markAsNotRelevant({ ...input, filterActions: [] })),
    ]).toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
  });
});

describe.runIf(enabled)("kundeadgang i browserudvidelsen", () => {
  it("afviser tid og timer på en skjult kunde", async () => {
    const { open, closed, openProject, closedProject, member, seedTask } =
      await world();
    const api = deviceCaller("extension/2.9.1").extension;
    const { token } = member;
    const entry = { token, description: "Tid", hours: 1, date: "2026-12-01" };
    const { id } = await api.createTimeEntry({ ...entry, clientId: open.id });
    for (const ref of [
      { clientId: closed.id },
      { projectId: closedProject.id },
    ]) {
      expect
        .soft([
          await codeOf(api.createTimeEntry({ ...entry, ...ref })),
          await codeOf(api.updateTimeEntry({ ...entry, id, ...ref })),
          await codeOf(
            api.updateTimerState({
              token,
              isRunning: true,
              isFreshStart: true,
              startTime: new Date().toISOString(),
              ...ref,
            }),
          ),
        ])
        .toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
    }
    const hidden = await seedTask({ clientId: closed.id });
    expect
      .soft(await codeOf(api.updateTimerState({ token, taskId: hidden.id })))
      .toBe("NOT_FOUND");
    expect(
      await codeOf(
        api.createTimeEntry({ ...entry, projectId: openProject.id }),
      ),
    ).toBe("OK");
  });

  it("lader en timer på en kunde, der siden er skjult, sættes på pause", async () => {
    const { closed, member } = await world();
    await db.insert(timerStates).values({
      userId: member.userId,
      organizationId: member.orgId,
      isRunning: true,
      startTime: new Date(Date.now() - 60_000),
      clientId: closed.id,
      lastSyncedFrom: "extension",
    });
    const api = deviceCaller("extension/2.9.1").extension;
    await api.updateTimerState({
      token: member.token,
      isRunning: false,
      elapsedSeconds: 60,
      clientId: closed.id,
    });
    const [row] = await db
      .select()
      .from(timerStates)
      .where(eq(timerStates.userId, member.userId));
    expect(row.isRunning).toBe(false);
    expect(row.elapsedSeconds).toBe(60);
  });
});
