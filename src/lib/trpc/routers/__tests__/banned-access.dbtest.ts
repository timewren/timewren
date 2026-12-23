/** En spærret konto mister adgangen på alle veje, ikke kun ved næste login. */
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
});

import { verifyMcpToken } from "@/lib/api/mcp-auth";
import { authenticateApiKey } from "@/lib/api/middleware";
import { db } from "@/lib/db";
import { apiKeys, sessions, users } from "@/lib/db/schema";
import {
  type Account,
  deviceCaller,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedKey(account: Account) {
  const key = `tk_live_${randomUUID()}`;
  await db.insert(apiKeys).values({
    userId: account.userId,
    organizationId: account.orgId,
    name: "Test",
    keyHash: createHash("sha256").update(key).digest("hex"),
    keyPrefix: key.slice(0, 12),
    scopes: ["clients:read"],
  } as never);
  return key;
}

async function access(account: Account, key: string) {
  const rest = await authenticateApiKey(
    new NextRequest("http://localhost/api/v1/clients", {
      headers: { authorization: `Bearer ${key}` },
    }),
  );
  const extension = await deviceCaller("extension/2.9.1")
    .extension.getProjectsAndClients({ token: account.token })
    .then(
      () => true,
      (error: { code?: string }) => error.code,
    );
  const open = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, account.userId));
  return {
    rest: "context" in rest ? true : rest.error.status,
    mcp: !!(await verifyMcpToken(new Request("http://localhost"), key)),
    extension,
    sessions: open.length,
  };
}

describe.runIf(enabled)("spærret domæne", () => {
  it("lukker sessioner, API-nøgler og udvidelsen med det samme", async () => {
    const admin = await seedAccount();
    await db
      .update(users)
      .set({ role: "admin" })
      .where(eq(users.id, admin.userId));
    const domain = `d${randomUUID().slice(0, 8)}.test`;
    const [banned, bystander] = [await seedAccount(), await seedAccount()];
    await db
      .update(users)
      .set({ email: `x@${domain}` })
      .where(eq(users.id, banned.userId));
    const keys = [await seedKey(banned), await seedKey(bystander)];
    const open = { rest: true, mcp: true, extension: true, sessions: 1 };
    expect(await access(banned, keys[0])).toEqual(open);

    const result = await webCaller(admin).admin.bulkBanDomain({
      domains: [domain],
      banExistingUsers: true,
    });

    expect(result.usersBanned).toBe(1);
    expect(await access(banned, keys[0])).toEqual({
      rest: 401,
      mcp: false,
      extension: "UNAUTHORIZED",
      sessions: 0,
    });
    expect(await access(bystander, keys[1])).toEqual(open);
  });

  it("spærrer også en konto, hvis tidligere spærring er udløbet", async () => {
    const admin = await seedAccount();
    await db
      .update(users)
      .set({ role: "admin" })
      .where(eq(users.id, admin.userId));
    const domain = `d${randomUUID().slice(0, 8)}.test`;
    const account = await seedAccount();
    const key = await seedKey(account);
    await db
      .update(users)
      .set({
        email: `x@${domain}`,
        banned: true,
        banExpires: new Date(Date.now() - 3_600_000),
      })
      .where(eq(users.id, account.userId));
    expect(await access(account, key)).toMatchObject({ rest: true });

    await webCaller(admin).admin.bulkBanDomain({
      domains: [domain],
      banExistingUsers: true,
    });

    expect(await access(account, key)).toEqual({
      rest: 401,
      mcp: false,
      extension: "UNAUTHORIZED",
      sessions: 0,
    });
  });

  it("åbner igen, når spærringen er udløbet", async () => {
    const account = await seedAccount();
    const key = await seedKey(account);
    const device = () =>
      deviceCaller("desktop/1.0.0")
        .extension.org.members({ token: account.token })
        .then(
          () => true,
          () => false,
        );
    const states = [];
    for (const banExpires of [null, 3_600_000, -3_600_000]) {
      await db
        .update(users)
        .set({
          banned: true,
          banExpires: banExpires && new Date(Date.now() + banExpires),
        } as never)
        .where(eq(users.id, account.userId));
      const { rest, mcp, extension } = await access(account, key);
      states.push([rest, mcp, extension, await device()]);
    }
    const closed = [401, false, "UNAUTHORIZED", false];
    expect(states).toEqual([closed, closed, [true, true, true, true]]);
  });
});
