import { randomUUID } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  desktopDevices,
  organizationModules,
  organizations,
  timeEntries,
} from "@/lib/db/schema";
import { generateDeviceToken } from "@/lib/desktop-auth";
import { entryDateFromStr, toCopenhagenDateStr } from "@/lib/time/copenhagen";
import {
  type Account,
  deviceCaller,
  seedAccount,
  webCaller,
} from "../ext/__tests__/fixture";

// The device token is signed with the app secret.
vi.stubEnv("BETTER_AUTH_SECRET", "test-only-signing-secret");
const { POST: desktopPush } = await import("@/app/api/desktop/sync/push/route");

/**
 * The organisation's choice of off, warn or block gives the same result on
 * every path. The day already holds 10 hours; going past 13 leaves less than
 * 11 hours of rest.
 */

const TODAY = toCopenhagenDateStr(new Date());
type Mode = "off" | "warn" | "block";

async function seed(mode: Mode) {
  const account = await seedAccount();
  await db.insert(organizationModules).values({
    organizationId: account.orgId,
    moduleKey: "enterprise",
    isAvailable: true,
    isEnabled: true,
  } as never);
  await db
    .update(organizations)
    .set({
      complianceRuleDailyRest: mode,
      complianceRule48h: "off",
      complianceRuleWeeklyRest: "off",
    })
    .where(eq(organizations.id, account.orgId));
  const [other, entry] = await db
    .insert(timeEntries)
    .values(
      ["10", "2"].map((hours) => ({
        userId: account.userId,
        organizationId: account.orgId,
        description: "Original",
        hours,
        date: entryDateFromStr(TODAY),
      })),
    )
    .returning();
  return { account, otherId: other.id, entryId: entry.id };
}

const entriesExcept = (account: Account, id: string) =>
  db.query.timeEntries.findMany({
    where: and(eq(timeEntries.userId, account.userId), ne(timeEntries.id, id)),
  });

const hoursOf = async (id: string) =>
  Number(
    (await db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) }))
      ?.hours,
  );

const extension = (account: Account) => ({
  api: deviceCaller("extension/2.6.0").extension,
  auth: { token: account.token, organizationId: account.orgId },
});

async function push(account: Account, action: string, data: object) {
  const deviceId = randomUUID();
  await db
    .insert(desktopDevices)
    .values({ id: deviceId, userId: account.userId, machineId: deviceId });
  const token = await generateDeviceToken(account.userId, deviceId, "solo");
  const response = await desktopPush(
    new Request("http://localhost/api/desktop/sync/push", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        entities: [
          {
            type: "time_entry",
            action,
            localId: "local-1",
            localUpdatedAt: new Date(Date.now() + 60_000).toISOString(),
            data,
          },
        ],
      }),
    }) as never,
  );
  const body = await response.json();
  expect(body.errors ?? []).toEqual([]);
  return { complianceWarnings: body.accepted[0].warnings ?? [] };
}

type Save = (
  account: Account,
  entryId: string,
  hours: number,
) => Promise<{ complianceWarnings?: string[] }>;

const edits: Array<[string, Save]> = [
  [
    "extension update",
    (account, id, hours) => {
      const { api, auth } = extension(account);
      return api.updateTimeEntry({ ...auth, id, hours, date: TODAY });
    },
  ],
  [
    "quick edit of hours",
    (account, id, hours) =>
      webCaller(account).time.quickUpdateHours({ id, hours }),
  ],
  [
    "quick edit of the time range",
    (account, id, hours) =>
      webCaller(account).time.quickUpdateTimeRange({ id, hours }),
  ],
];

const createInExtension = (account: Account, extra: object = {}) => {
  const { api, auth } = extension(account);
  return api.createTimeEntry({
    ...auth,
    description: "Ny",
    hours: 5,
    date: TODAY,
    ...extra,
  });
};

describe.skipIf(process.env.TT_DB_TESTS !== "1")(
  "working-time rules on every path",
  () => {
    describe.each(edits)("%s", (_name, save) => {
      it("off saves without a warning", async () => {
        const { account, entryId } = await seed("off");
        const result = await save(account, entryId, 5);
        expect(result.complianceWarnings).toEqual([]);
        expect(await hoursOf(entryId)).toBe(5);
      });

      it("warn saves with a warning", async () => {
        const { account, entryId } = await seed("warn");
        const result = await save(account, entryId, 5);
        expect(result.complianceWarnings).toHaveLength(1);
        expect(await hoursOf(entryId)).toBe(5);
      });

      it("block refuses more hours, but always allows fewer", async () => {
        const { account, entryId, otherId } = await seed("block");
        await expect(save(account, entryId, 5)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(await hoursOf(entryId)).toBe(2);

        await db
          .update(timeEntries)
          .set({ hours: "16" })
          .where(eq(timeEntries.id, otherId));
        await save(account, otherId, 15);
        expect(await hoursOf(otherId)).toBe(15);
      });
    });

    it("extension create follows off, warn and block", async () => {
      const off = await seed("off");
      expect(await createInExtension(off.account)).toMatchObject({
        complianceWarnings: [],
      });
      const warn = await seed("warn");
      const warned = await createInExtension(warn.account);
      expect(
        "complianceWarnings" in warned && warned.complianceWarnings,
      ).toHaveLength(1);

      const block = await seed("block");
      await expect(createInExtension(block.account)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await entriesExcept(block.account, block.otherId)).toHaveLength(1);
    });

    it("a stopped timer in the extension is saved with a warning", async () => {
      const { account, otherId } = await seed("block");
      const end = Date.now();
      const saved = await createInExtension(account, {
        startTime: new Date(end - 5 * 3_600_000).toISOString(),
        endTime: new Date(end).toISOString(),
      });
      expect(
        "complianceWarnings" in saved && saved.complianceWarnings?.length,
      ).toBeGreaterThan(0);
      expect(await entriesExcept(account, otherId)).toHaveLength(2);
    });

    it("desktop sync sends an approved entry back to approval on new hours", async () => {
      const { account, entryId } = await seed("off");
      await db
        .update(timeEntries)
        .set({ approvalStatus: "approved", approvedAt: new Date() })
        .where(eq(timeEntries.id, entryId));
      const status = async () =>
        (
          await db.query.timeEntries.findFirst({
            where: eq(timeEntries.id, entryId),
          })
        )?.approvalStatus;
      await push(account, "update", { id: entryId, description: "Tekst" });
      expect(await status()).toBe("approved");
      await push(account, "update", { id: entryId, hours: "4" });
      expect(await status()).toBe("pending");
    });

    it.each(["off", "warn", "block"] as const)(
      "desktop sync always saves (%s)",
      async (mode) => {
        const { account, entryId, otherId } = await seed(mode);
        const warnings = mode === "off" ? 0 : 1;
        const updated = await push(account, "update", {
          id: entryId,
          hours: "5",
        });
        expect(updated.complianceWarnings).toHaveLength(warnings);
        expect(await hoursOf(entryId)).toBe(5);

        const created = await push(account, "create", {
          description: "Ny",
          hours: "1",
          date: TODAY,
        });
        expect(created.complianceWarnings).toHaveLength(warnings);
        expect(await entriesExcept(account, otherId)).toHaveLength(2);

        const text = await push(account, "update", {
          id: entryId,
          description: "Kun tekst",
        });
        expect(text.complianceWarnings).toEqual([]);
      },
    );
  },
);
