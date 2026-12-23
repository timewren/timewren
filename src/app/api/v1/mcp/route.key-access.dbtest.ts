/**
 * A key works only on its account's brand and in the organization it was made
 * for. Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway database.
 */
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as me } from "@/app/api/v1/me/route";
import { db } from "@/lib/db";
import { members, users } from "@/lib/db/schema";
import {
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { apiRequest, createApiKey, mcpRpc } from "@/test/api-db";

const enabled = process.env.TT_DB_TESTS === "1";

const rest = async (key: string, host?: string) =>
  (await me(apiRequest(key, "/api/v1/me", { host }))).status;
const mcp = async (key: string, host?: string) =>
  (await mcpRpc(key, "tools/call", { name: "whoami", arguments: {} }, host))
    .status;

describe.skipIf(!enabled)("API key access", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a key on the other brand's host in REST and MCP", async () => {
    const account = await seedAccount();
    await db
      .update(users)
      .set({ brand: "timewren" } as never)
      .where(eq(users.id, account.userId));
    const key = await createApiKey(account);
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    vi.stubEnv("TIMEWREN_APP_ENABLED", "1");

    expect(await rest(key, "app.timetrack.dk")).toBe(401);
    expect(await mcp(key, "app.timetrack.dk")).toBe(401);
    expect(await mcp(key, "timewren.com")).toBe(200);
  });

  it("refuses a key whose owner has left its organization", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    // The member also has an organization of their own to fall back to
    const own = await seedAccount();
    await db.insert(members).values({
      id: `left-${crypto.randomUUID()}`,
      organizationId: own.orgId,
      userId: member.userId,
      role: "owner",
    } as never);
    const key = await createApiKey(member);
    expect(await rest(key)).toBe(200);
    expect(await mcp(key)).toBe(200);

    await db
      .delete(members)
      .where(
        and(
          eq(members.userId, member.userId),
          eq(members.organizationId, owner.orgId),
        ),
      );

    expect(await rest(key)).toBe(403);
    expect(await mcp(key)).toBe(403);
  });

  it("keeps a key without an organization working", async () => {
    const account = await seedAccount();
    const key = await createApiKey({ userId: account.userId, orgId: null });

    expect(await rest(key)).toBe(200);
    expect(await mcp(key)).toBe(200);
  });
});
