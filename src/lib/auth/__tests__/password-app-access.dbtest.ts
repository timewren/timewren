/**
 * En ny adgangskode logger også apps ud: desktop-enheder, udvidelses- og
 * enhedstokens og forbundne AI-apps. API-nøgler følger ikke adgangskoden.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { hasActiveApiKeys } from "@/lib/auth/revoke-app-access";
import { db } from "@/lib/db";
import {
  apiKeys,
  desktopDevices,
  deviceAuthCodes,
  extensionTokens,
  oauthAccessTokens,
  oauthClients,
  oauthConsents,
  oauthRefreshTokens,
} from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const inOneHour = () => new Date(Date.now() + 3_600_000);
const OLD_PASSWORD = randomUUID();
const NEW_PASSWORD = randomUUID();

/** En konto med adgangskode og én af hver slags app-adgang. */
async function seedConnectedAccount() {
  const { userId, orgId } = await seedAccount();
  const ctx = await auth.$context;
  await ctx.internalAdapter.createAccount({
    userId,
    providerId: "credential",
    accountId: userId,
    password: await ctx.password.hash(OLD_PASSWORD),
  });
  await db
    .insert(desktopDevices)
    .values({ userId, machineId: `machine-${randomUUID()}` });
  await db.insert(deviceAuthCodes).values({
    codeHash: randomUUID().replaceAll("-", ""),
    userId,
    organizationId: orgId,
    state: randomUUID(),
    codeChallenge: randomUUID(),
    deviceId: randomUUID(),
    clientKind: "desktop",
    expiresAt: inOneHour(),
  });
  const clientId = randomUUID();
  await db.insert(oauthClients).values({
    id: randomUUID(),
    clientId,
    redirectUris: ["https://client.test/callback"],
  });
  const grant = {
    clientId,
    userId,
    referenceId: orgId,
    scopes: ["offline_access"],
    expiresAt: inOneHour(),
  };
  await db
    .insert(oauthAccessTokens)
    .values({ ...grant, id: randomUUID(), token: randomUUID() });
  await db
    .insert(oauthRefreshTokens)
    .values({ ...grant, id: randomUUID(), token: randomUUID() });
  await db.insert(oauthConsents).values({
    id: randomUUID(),
    clientId,
    userId,
    referenceId: orgId,
    scopes: ["offline_access"],
  });
  await db.insert(apiKeys).values({
    userId,
    organizationId: orgId,
    name: "Integration",
    keyHash: randomUUID().replaceAll("-", ""),
    keyPrefix: "tk_live_test",
  });
  return userId;
}

/** Antal adgange af hver slags, der stadig virker for brugeren. */
async function activeAccess(userId: string) {
  const [devices, codes, extension, access, refresh, consents, keys] =
    await Promise.all([
      db.query.desktopDevices.findMany({
        where: eq(desktopDevices.userId, userId),
      }),
      db.query.deviceAuthCodes.findMany({
        where: eq(deviceAuthCodes.userId, userId),
      }),
      db.query.extensionTokens.findMany({
        where: eq(extensionTokens.userId, userId),
      }),
      db.query.oauthAccessTokens.findMany({
        where: eq(oauthAccessTokens.userId, userId),
      }),
      db.query.oauthRefreshTokens.findMany({
        where: eq(oauthRefreshTokens.userId, userId),
      }),
      db.query.oauthConsents.findMany({
        where: eq(oauthConsents.userId, userId),
      }),
      db.query.apiKeys.findMany({ where: eq(apiKeys.userId, userId) }),
    ]);
  return {
    desktop: devices.length,
    loginCodes: codes.filter((row) => !row.usedAt).length,
    extension: extension.filter((row) => !row.isRevoked).length,
    oauthAccess: access.filter((row) => !row.revoked).length,
    oauthRefresh: refresh.filter((row) => !row.revoked).length,
    consents: consents.length,
    apiKeys: keys.filter((row) => !row.isRevoked).length,
  };
}

const allActive = {
  desktop: 1,
  loginCodes: 1,
  extension: 1,
  oauthAccess: 1,
  oauthRefresh: 1,
  consents: 1,
  apiKeys: 1,
};
const onlyApiKeys = {
  desktop: 0,
  loginCodes: 0,
  extension: 0,
  oauthAccess: 0,
  oauthRefresh: 0,
  consents: 0,
  apiKeys: 1,
};

async function changePassword(
  userId: string,
  body: { currentPassword: string; revokeOtherSessions: boolean },
) {
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId);
  const { makeSignature } = await import("better-auth/crypto");
  const signature = await makeSignature(session.token, ctx.secret);
  const cookie = `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${signature}`)}`;
  return auth.handler(
    new Request(`${ctx.baseURL}/change-password`, {
      method: "POST",
      headers: {
        cookie,
        origin: new URL(ctx.baseURL).origin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...body, newPassword: NEW_PASSWORD }),
    }),
  );
}

describe.skipIf(!enabled)("auth: apps efter en ny adgangskode", () => {
  it("nulstilling logger apps ud, men kun for brugeren selv", async () => {
    const userId = await seedConnectedAccount();
    const other = await seedConnectedAccount();
    const ctx = await auth.$context;
    const token = randomUUID().replaceAll("-", "");
    await ctx.internalAdapter.createVerificationValue({
      identifier: `reset-password:${token}`,
      value: userId,
      expiresAt: inOneHour(),
    });
    expect(await activeAccess(userId)).toEqual(allActive);

    await auth.api.resetPassword({
      body: { newPassword: NEW_PASSWORD, token },
    });

    expect(await activeAccess(userId)).toEqual(onlyApiKeys);
    expect(await activeAccess(other)).toEqual(allActive);
  });

  it("kodeskift, der lukker andre sessioner, logger også apps ud", async () => {
    const userId = await seedConnectedAccount();
    const res = await changePassword(userId, {
      currentPassword: OLD_PASSWORD,
      revokeOtherSessions: true,
    });
    expect(res.status).toBe(200);
    expect(await activeAccess(userId)).toEqual(onlyApiKeys);
  });

  it("kodeskift, der beholder andre sessioner, beholder også apps", async () => {
    const userId = await seedConnectedAccount();
    const res = await changePassword(userId, {
      currentPassword: OLD_PASSWORD,
      revokeOtherSessions: false,
    });
    expect(res.status).toBe(200);
    expect(await activeAccess(userId)).toEqual(allActive);
  });

  it("kun API-nøgler, der stadig virker, nævnes i mailen", async () => {
    const userId = await seedConnectedAccount();
    expect(await hasActiveApiKeys(db, userId)).toBe(true);
    const own = eq(apiKeys.userId, userId);
    await db
      .update(apiKeys)
      .set({ expiresAt: new Date(0) })
      .where(own);
    expect(await hasActiveApiKeys(db, userId)).toBe(false);
    await db
      .update(apiKeys)
      .set({ expiresAt: null, isRevoked: true })
      .where(own);
    expect(await hasActiveApiKeys(db, userId)).toBe(false);
  });

  it("et afvist kodeskift ændrer ingenting", async () => {
    const userId = await seedConnectedAccount();
    const res = await changePassword(userId, {
      currentPassword: randomUUID(),
      revokeOtherSessions: true,
    });
    expect(res.status).toBe(400);
    expect(await activeAccess(userId)).toEqual(allActive);
  });
});
