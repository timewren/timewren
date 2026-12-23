/** security.disable2FA: oprydning efter better-auth, aldrig selve slukningen. */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { trustedDevices, twoFactors, users } from "@/lib/db/schema";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedTwoFactor(userId: string, on: boolean) {
  await db
    .update(users)
    .set({ twoFactorEnabled: on })
    .where(eq(users.id, userId));
  await db.insert(twoFactors).values({
    id: randomUUID(),
    userId,
    secret: "x",
    backupCodes: "[]",
  });
  await db.insert(trustedDevices).values({
    id: randomUUID(),
    userId,
    deviceToken: randomUUID(),
    expiresAt: new Date(Date.now() + 86_400_000),
  } as never);
}

async function state(userId: string) {
  const [user] = await db
    .select({ on: users.twoFactorEnabled })
    .from(users)
    .where(eq(users.id, userId));
  const secrets = await db
    .select()
    .from(twoFactors)
    .where(eq(twoFactors.userId, userId));
  const devices = await db
    .select()
    .from(trustedDevices)
    .where(eq(trustedDevices.userId, userId));
  return { on: user.on, secrets: secrets.length, devices: devices.length };
}

describe.runIf(enabled)("security.disable2FA", () => {
  it("rører intet, så længe 2FA er slået til", async () => {
    const acc = await seedAccount();
    await seedTwoFactor(acc.userId, true);

    await expect(webCaller(acc).security.disable2FA()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    expect(await state(acc.userId)).toEqual({
      on: true,
      secrets: 1,
      devices: 1,
    });
  });

  it("rydder betroede enheder, når better-auth har slået 2FA fra", async () => {
    const acc = await seedAccount();
    await seedTwoFactor(acc.userId, false);

    await webCaller(acc).security.disable2FA();

    expect(await state(acc.userId)).toEqual({
      on: false,
      secrets: 1,
      devices: 0,
    });
  });
});
