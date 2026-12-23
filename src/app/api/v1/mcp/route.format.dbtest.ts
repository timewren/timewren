/**
 * Compact answers and readable errors in MCP. Requires TT_DB_TESTS=1 and
 * DATABASE_URL to a throwaway database.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { organizations, timeEntries, users } from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { createApiKey, createClientRow, mcpRpc, mcpTool } from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup() {
  const account = await seedAccount();
  const key = await createApiKey(account);
  const clientId = await createClientRow(account, { email: "c@acme.example" });
  await db.insert(timeEntries).values(
    Array.from({ length: 100 }, (_, i) => ({
      userId: account.userId,
      organizationId: account.orgId,
      clientId,
      description: `Weekly maintenance and small fixes ${i}`,
      hours: "1.00",
      date: new Date(Date.UTC(2026, 0, 1 + i)),
      billableRate: "100.00",
      isBillable: true,
    })) as never,
  );
  return { account, key, clientId };
}

describe.skipIf(!enabled)("MCP answers", () => {
  it("fits 100 entries in an agent's context, with detail: full on request", async () => {
    const { key, clientId } = await setup();

    const compact = await mcpTool(key, "list_time_entries");
    expect(compact.text.length).toBeLessThan(40_000);
    expect(JSON.stringify(compact.structured).length).toBeLessThan(40_000);
    expect(compact.data.entries).toHaveLength(100);
    expect(compact.data.entries[0]).toMatchObject({
      clientId,
      clientName: "Acme",
      hours: "1.00",
    });
    expect(compact.text).not.toContain("c@acme.example");

    const full = await mcpTool(key, "list_time_entries", { detail: "full" });
    expect(full.data.entries[0].client.email).toBe("c@acme.example");

    const clientsList = await mcpTool(key, "list_clients");
    expect(clientsList.data[0]).toEqual({
      id: clientId,
      name: "Acme",
      company: null,
      defaultHourlyRate: "100.00",
      isArchived: false,
    });
    expect(
      (await mcpTool(key, "list_clients", { detail: "full" })).data[0].email,
    ).toBe("c@acme.example");
  });

  it("describes the output of every read tool", async () => {
    const { key } = await setup();
    const { body } = await mcpRpc(key, "tools/list", {});
    const missing = body.result.tools
      .filter(
        (t: { annotations?: { readOnlyHint?: boolean } }) =>
          t.annotations?.readOnlyHint,
      )
      .filter((t: { outputSchema?: unknown }) => !t.outputSchema)
      .map((t: { name: string }) => t.name);
    expect(missing).toEqual([]);

    for (const name of [
      "whoami",
      "list_clients",
      "list_time_entries",
      "list_activity_types",
      "list_prepaid_packages",
      "unbilled_summary",
      "list_invoices",
      "list_projects",
    ]) {
      const result = await mcpTool(key, name);
      expect(result.isError, `${name}: ${result.text}`).toBe(false);
      expect(result.structured, name).toBeTruthy();
    }
  });

  it("explains errors in plain words", async () => {
    const { account, key } = await setup();
    await db
      .update(users)
      .set({ locale: "en" } as never)
      .where(eq(users.id, account.userId));
    const cases: Array<[string, object, RegExp]> = [
      ["get_client", { id: "acme" }, /^id: not a valid uuid/i],
      ["get_client", { id: randomUUID() }, /not found/i],
      [
        "create_time_entry",
        {
          description: "x",
          hours: 1,
          date: "2026-12-01",
          startTime: "2026-12-01T09:00:00",
        },
        /startTime/,
      ],
      ["week_timesheet", { week: "next" }, /YYYY-MM-DD/],
      ["list_invoices", { status: "betalt" }, /draft.*sent.*paid.*overdue/],
    ];
    for (const [name, args, expected] of cases) {
      const result = await mcpTool(key, name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toMatch(expected);
      // No validator patterns or raw issue lists
      expect(result.text, name).not.toContain("\\d");
      expect(result.text, name).not.toContain('"code"');
    }
  });

  it("says who and when in whoami, and when time is internal", async () => {
    const { account, key } = await setup();
    await db
      .update(organizations)
      .set({ name: "Studio North" } as never)
      .where(eq(organizations.id, account.orgId));

    const me = await mcpTool(key, "whoami");
    expect(me.data).toMatchObject({
      userId: account.userId,
      organizationName: "Studio North",
      currency: "DKK",
      timeZone: "Europe/Copenhagen",
      language: "da",
    });
    expect(me.data.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const internal = await mcpTool(key, "create_time_entry", {
      description: "Own admin",
      hours: 1,
      date: "2026-12-01",
    });
    expect(internal.texts.join(" ")).toContain("internal time");
  });
});
