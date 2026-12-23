/**
 * list_projects and find. Requires TT_DB_TESTS=1 and DATABASE_URL to a
 * throwaway database.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { projects, users } from "@/lib/db/schema";
import {
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { createApiKey, createClientRow, mcpTool } from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

async function setup() {
  const account = await seedAccount();
  await db
    .update(users)
    .set({ defaultHourlyRate: "500.00" } as never)
    .where(eq(users.id, account.userId));
  const acme = await createClientRow(account, {
    name: "Acme",
    defaultHourlyRate: "700.00",
  });
  const other = await createClientRow(account, {
    name: "Bageriet",
    defaultHourlyRate: null,
  });
  const project = async (values: Record<string, unknown>) => {
    const [row] = await db
      .insert(projects)
      .values({
        userId: account.userId,
        organizationId: account.orgId,
        ...values,
      } as never)
      .returning({ id: projects.id });
    return row.id;
  };
  await project({ name: "Website", clientId: acme, hourlyRate: "900.00" });
  await project({ name: "Support", clientId: acme });
  await project({ name: "Webshop", clientId: other });
  await project({ name: "Old site", clientId: acme, status: "archived" });
  return { account, key: await createApiKey(account), acme, other };
}

type Row = { name: string; rate: string | null; type?: string };

describe.skipIf(!enabled)("MCP list_projects and find", () => {
  it("lists projects with the rate from project, client, then user", async () => {
    const { key } = await setup();

    const result = await mcpTool(key, "list_projects");

    const rates = Object.fromEntries(
      (result.data as Row[]).map((p) => [p.name, p.rate]),
    );
    expect(rates).toEqual({
      Support: "700.00",
      Webshop: "500.00",
      Website: "900.00",
    });
    const archived = await mcpTool(key, "list_projects", {
      includeArchived: true,
      search: "old",
    });
    expect(archived.data).toHaveLength(1);
  });

  it("finds the client and project from a few words", async () => {
    const { key } = await setup();

    const result = await mcpTool(key, "find", { query: "Acme, the website" });

    expect(result.data.matches[0]).toMatchObject({
      type: "project",
      name: "Website",
      clientName: "Acme",
      rate: "900.00",
    });
    expect(result.data.matches.length).toBeLessThanOrEqual(10);
    expect(
      result.data.matches.some(
        (m: Row) => m.type === "client" && m.name === "Acme",
      ),
    ).toBe(true);
    expect(JSON.stringify(result.data)).not.toContain("Webshop");
  });

  it("finds a client despite a genitive or a typo, right spelling first", async () => {
    const { account, key } = await setup();
    await createClientRow(account, { name: "Café Ægir ApS" });
    await createClientRow(account, { name: "Karin" });
    await createClientRow(account, { name: "Karen" });
    const names = async (query: string) =>
      ((await mcpTool(key, "find", { query })).data.matches as Row[]).map(
        (m) => m.name,
      );

    for (const query of [
      "Bageriets klippekort",
      "Bagereit",
      "Bagerit",
      "bagereits",
    ]) {
      expect(await names(query), query).toEqual(["Bageriet", "Webshop"]);
    }
    expect(await names("cafe aegir")).toEqual(["Café Ægir ApS"]);
    expect(await names("Karen")).toEqual(["Karen", "Karin"]);
    expect(await names("Tømreren")).toEqual([]);
  });

  it("shows a restricted member only their clients, and checks scopes", async () => {
    const { account, acme } = await setup();
    const member = await seedMember(account, { clientIds: [acme] });
    const memberKey = await createApiKey(member);

    const listed = await mcpTool(memberKey, "list_projects");
    expect((listed.data as Row[]).map((p) => p.name).sort()).toEqual([
      "Support",
      "Website",
    ]);
    const found = await mcpTool(memberKey, "find", { query: "Bageriet" });
    expect(found.data.matches).toEqual([]);

    const narrow = await createApiKey(account, ["projects:read"]);
    expect((await mcpTool(narrow, "list_projects")).isError).toBe(false);
    const denied = await mcpTool(narrow, "find", { query: "Acme" });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("clients:read");
  });
});
