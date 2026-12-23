/** Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md). */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { tasks } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { apiRequest, createApiKey, mcpTool } from "@/test/api-db";
import { DELETE } from "./route";

describe.skipIf(process.env.TT_DB_TESTS !== "1")("deleting a task", () => {
  let account: Account;
  let key: string;

  const remove = (
    id: string,
    { query = "", body, apiKey = key }: RemoveOptions = {},
  ) =>
    DELETE(
      apiRequest(apiKey, `/api/v1/tasks/${id}${query}`, {
        method: "DELETE",
        body,
      }),
      { params: Promise.resolve({ id }) },
    );
  type RemoveOptions = { query?: string; body?: unknown; apiKey?: string };

  const exists = async (id: string) =>
    !!(await db.query.tasks.findFirst({ where: eq(tasks.id, id) }));

  async function taskWithSubtask(owner = account) {
    const web = webCaller(owner);
    const task = await web.tasks.create({ title: "Slettes" });
    const sub = await web.tasks.createSubtask({
      parentTaskId: task.id,
      title: "Delopgave",
    });
    return { id: task.id, subId: sub.id };
  }

  beforeAll(async () => {
    account = await seedAccount();
    key = await createApiKey(account);
  });

  describe("DELETE /api/v1/tasks/{id}", () => {
    it.each([
      ["nothing", {}],
      ["confirm=false", { query: "?confirm=false" }],
      ["confirm: false", { body: { confirm: false } }],
    ])("answers 409 and keeps the task with %s", async (_name, options) => {
      const { id, subId } = await taskWithSubtask();
      const res = await remove(id, options);
      expect(res.status).toBe(409);
      const { error } = await res.json();
      expect(error.message).toContain("permanent");
      expect(error.message).toContain("confirm: true");
      expect(await exists(id)).toBe(true);
      expect(await exists(subId)).toBe(true);
    });

    it.each([
      ["the query", { query: "?confirm=true" }],
      ["the body", { body: { confirm: true } }],
    ])(
      "deletes the task and its subtasks with confirm in %s",
      async (_name, options) => {
        const { id, subId } = await taskWithSubtask();
        const kept = await webCaller(account).tasks.create({ title: "Bliver" });
        const res = await remove(id, options);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ data: { success: true } });
        expect(await exists(id)).toBe(false);
        expect(await exists(subId)).toBe(false);
        expect(await exists(kept.id)).toBe(true);
      },
    );

    it.each([
      ["query", { query: "?confirm=yes" }],
      ["body", { body: { confirm: "true" } }],
    ])(
      "answers 400 to a confirm that is not true or false in the %s",
      async (_name, options) => {
        const { id } = await taskWithSubtask();
        expect((await remove(id, options)).status).toBe(400);
        expect(await exists(id)).toBe(true);
      },
    );

    it("answers 404 for another organization's task and leaves it alone", async () => {
      const { id } = await taskWithSubtask(await seedAccount());
      expect((await remove(id)).status).toBe(404);
      expect((await remove(id, { query: "?confirm=true" })).status).toBe(404);
      expect(await exists(id)).toBe(true);
    });

    it("needs the tasks:write scope", async () => {
      const { id } = await taskWithSubtask();
      const apiKey = await createApiKey(account, ["tasks:read"]);
      const res = await remove(id, { query: "?confirm=true", apiKey });
      expect(res.status).toBe(403);
      expect(await exists(id)).toBe(true);
    });
  });

  describe("MCP delete_task", () => {
    it("refuses without confirm: true and says how to confirm", async () => {
      const { id } = await taskWithSubtask();
      for (const args of [{ id }, { id, confirm: false }]) {
        const result = await mcpTool(key, "delete_task", args);
        expect(result.isError).toBe(true);
        expect(result.text).toContain("permanent");
        expect(result.text).toContain("confirm: true");
      }
      expect(await exists(id)).toBe(true);
    });

    it("deletes the task and its subtasks with confirm: true", async () => {
      const { id, subId } = await taskWithSubtask();
      const result = await mcpTool(key, "delete_task", { id, confirm: true });
      expect(result.isError, result.text).toBe(false);
      expect(result.data).toEqual({ id, deleted: true });
      expect(await exists(id)).toBe(false);
      expect(await exists(subId)).toBe(false);
    });

    it("needs the tasks:write scope", async () => {
      const { id } = await taskWithSubtask();
      const apiKey = await createApiKey(account, ["tasks:read"]);
      const result = await mcpTool(apiKey, "delete_task", {
        id,
        confirm: true,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("tasks:write");
      expect(await exists(id)).toBe(true);
    });
  });
});
