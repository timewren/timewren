/**
 * Desktop-ruterne svarer kun en enhed, der stadig er registreret på en aktiv
 * bruger.
 */

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
  process.env.ENCRYPTION_KEY ??= "d".repeat(64);
});

import { db } from "@/lib/db";
import { desktopDevices, users } from "@/lib/db/schema";
import { generateDeviceToken } from "@/lib/desktop-auth";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import * as settings from "./settings/route";
import { GET as full } from "./sync/full/route";
import { GET as pull } from "./sync/pull/route";
import { POST as push } from "./sync/push/route";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedDevice(account: Account) {
  const deviceId = randomUUID();
  await db.insert(desktopDevices).values({
    id: deviceId,
    userId: account.userId,
    machineId: `machine-${deviceId}`,
  });
  const token = await generateDeviceToken(account.userId, deviceId, "solo");
  return { deviceId, token };
}

/** Statuskoden fra hver rute, der tager imod et enhedstoken. */
async function statuses(token: string) {
  const req = (path: string, method = "GET", body?: unknown) =>
    new NextRequest(`https://app.test/api/desktop${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        // Egen IP pr. kald, så rate limits ikke deles mellem tests.
        "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const since = "2026-01-01T00:00:00.000Z";
  return {
    full: (await full(req("/sync/full"))).status,
    pull: (await pull(req(`/sync/pull?since=${since}`))).status,
    push: (await push(req("/sync/push", "POST", { entities: [] }))).status,
    settingsGet: (await settings.GET(req("/settings"))).status,
    settingsPut: (await settings.PUT(req("/settings", "PUT", {}))).status,
  };
}

const all = (status: number) => ({
  full: status,
  pull: status,
  push: status,
  settingsGet: status,
  settingsPut: status,
});

describe.runIf(enabled)("desktop: fjernet enhed", () => {
  it("svarer 401, så snart brugeren har fjernet enheden", async () => {
    const account = await seedAccount();
    const removed = await seedDevice(account);
    const kept = await seedDevice(account);
    expect(await statuses(removed.token)).toEqual(all(200));

    await webCaller(account).desktop.removeDevice({
      deviceId: removed.deviceId,
    });

    expect(await statuses(removed.token)).toEqual(all(401));
    // Brugerens andre enheder er uberørte.
    expect(await statuses(kept.token)).toEqual(all(200));
  });

  it("svarer 401 for en spærret bruger og for en anden brugers enhed", async () => {
    const account = await seedAccount();
    const { deviceId, token } = await seedDevice(account);
    const other = await seedAccount();
    const mismatch = await generateDeviceToken(other.userId, deviceId, "solo");
    expect(await statuses(mismatch)).toEqual(all(401));

    await db
      .update(users)
      .set({ banned: true })
      .where(eq(users.id, account.userId));
    expect(await statuses(token)).toEqual(all(401));
  });

  it("svarer igen, når spærringen er udløbet", async () => {
    const account = await seedAccount();
    const { token } = await seedDevice(account);
    const ban = (banExpires: Date) =>
      db
        .update(users)
        .set({ banned: true, banExpires })
        .where(eq(users.id, account.userId));

    await ban(new Date(Date.now() + 3_600_000));
    expect(await statuses(token)).toEqual(all(401));

    await ban(new Date(Date.now() - 3_600_000));
    expect(await statuses(token)).toEqual(all(200));
  });
});
