/**
 * The log of what AI apps changed, resources, prompts and Danish tool texts.
 * Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { orgAuditLogs, users } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { appRouter } from "@/lib/trpc/routers/index";
import { createApiKey, createClientRow, mcpRpc, mcpTool } from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

const logged = (account: Account) =>
  db.query.orgAuditLogs.findMany({
    where: and(
      eq(orgAuditLogs.organizationId, account.orgId),
      eq(orgAuditLogs.action, "mcp_action"),
    ),
  });

const callerFor = (account: Account) =>
  appRouter.createCaller({
    session: {
      user: { id: account.userId },
      activeOrganizationId: account.orgId,
    } as never,
    db,
    headers: new Headers(),
  });

const entry = (clientId: string, description = "Hemmelig tekst") => ({
  clientId,
  description,
  hours: 1,
  date: "2026-12-01",
});

describe.skipIf(!enabled)("the log of AI actions", () => {
  it("counts what was created, once per key, and shows it to the user", async () => {
    const account = await seedAccount();
    const clientId = await createClientRow(account);
    const key = await createApiKey(account);
    const once = { ...entry(clientId), idempotencyKey: randomUUID() };
    await mcpTool(key, "create_time_entry", once);
    await mcpTool(key, "create_time_entry", once);
    const batch = {
      entries: [entry(clientId), entry(clientId)],
      idempotencyKey: randomUUID(),
    };
    await mcpTool(key, "create_time_entries", { ...batch, dryRun: true });
    const made = await mcpTool(key, "create_time_entries", batch);
    expect(made.data.created).toBe(2);
    await mcpTool(key, "create_time_entries", batch);

    const [group, ...others] =
      await callerFor(account).connectedApps.activity();
    expect(others).toEqual([]);
    expect(group).toMatchObject({
      appName: "Test",
      tool: "create_time_entry",
      count: 3,
    });
  });

  it("logs neither reads, failures nor text", async () => {
    const account = await seedAccount();
    const clientId = await createClientRow(account);
    const key = await createApiKey(account);
    await mcpTool(key, "list_time_entries");
    await mcpTool(key, "create_time_entry", {
      ...entry(clientId),
      clientId: randomUUID(),
    });
    expect(await logged(account)).toEqual([]);

    await mcpTool(key, "create_time_entry", entry(clientId));
    const rows = await logged(account);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0].metadata)).not.toContain("Hemmelig");
  });

  it("shows a user only their own connections' actions", async () => {
    const owner = await seedAccount();
    const clientId = await createClientRow(owner);
    await mcpTool(
      await createApiKey(owner),
      "create_time_entry",
      entry(clientId),
    );
    const member = await seedMember(owner);
    const activity = await callerFor({
      ...member,
      orgId: owner.orgId,
    }).connectedApps.activity();
    expect(activity).toEqual([]);
  });
});

describe.skipIf(!enabled)("resources, prompts and language", () => {
  const read = async (key: string, uri: string) => {
    const { body } = await mcpRpc(key, "resources/read", { uri });
    return {
      error: body.error,
      data: body.result && JSON.parse(body.result.contents[0].text),
    };
  };

  it("reads a client and the overviews within the key's scopes", async () => {
    const account = await seedAccount();
    const clientId = await createClientRow(account);
    const key = await createApiKey(account);
    await mcpTool(key, "create_time_entry", {
      ...entry(clientId),
      hours: 2,
      date: (await mcpTool(key, "whoami")).data.today,
    });

    expect(
      (await read(key, `timetrack://clients/${clientId}`)).data,
    ).toMatchObject({
      name: "Acme",
      projects: [],
      klippekort: [],
      unbilled: { hours: "2.00", amount: "200.00" },
    });
    expect((await read(key, "timetrack://overview/today")).data).toMatchObject({
      hours: 2,
      timer: { running: false },
    });
    expect((await read(key, "timetrack://overview/week")).data.totalHours).toBe(
      2,
    );

    const narrow = await createApiKey(account, ["clients:read"]);
    expect(
      (await read(narrow, "timetrack://overview/week")).error,
    ).toBeDefined();
    const client = (await read(narrow, `timetrack://clients/${clientId}`)).data;
    expect(client.name).toBe("Acme");
    expect(client).not.toHaveProperty("unbilled");
    expect(client).not.toHaveProperty("klippekort");

    const stranger = await createApiKey(await seedAccount());
    expect(
      (await read(stranger, `timetrack://clients/${clientId}`)).error,
    ).toBeDefined();
  });

  it("follows the user's language", async () => {
    const account = await seedAccount();
    const key = await createApiKey(account);
    const texts = async (locale: string) => {
      await db
        .update(users)
        .set({ locale })
        .where(eq(users.id, account.userId));
      const tools = await mcpRpc(key, "tools/list", {});
      const prompts = await mcpRpc(key, "prompts/list", {});
      return {
        tool: tools.body.result.tools.find(
          (t: { name: string }) => t.name === "timer_status",
        ).title,
        prompts: prompts.body.result.prompts.map(
          (p: { title: string }) => p.title,
        ),
      };
    };
    expect(await texts("da")).toEqual({
      tool: "Timerens status",
      prompts: [
        "Lav ugens timeseddel",
        "Hvad mangler at blive faktureret?",
        "Ryd op i dagens tid",
      ],
    });
    expect((await texts("en")).tool).toBe("Timer status");
    const prompt = await mcpRpc(key, "prompts/get", {
      name: "weekly_timesheet",
      arguments: { week: "2026-12-14" },
    });
    expect(prompt.body.result.messages[0].content.text).toContain("2026-12-14");
  });
});
