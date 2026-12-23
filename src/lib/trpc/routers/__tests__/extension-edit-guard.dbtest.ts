import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  members,
  organizations,
  timeEntries,
  timesheetWeeks,
} from "@/lib/db/schema";
import { weekStartOf } from "@/lib/enterprise/edit-guard";
import { entryDateFromStr, toCopenhagenDateStr } from "@/lib/time/copenhagen";
import {
  type Account,
  deviceCaller,
  seedAccount,
  seedMember,
} from "../ext/__tests__/fixture";

const TODAY = toCopenhagenDateStr(new Date());
const OLD_DAY = toCopenhagenDateStr(new Date(Date.now() - 60 * 86_400_000));

const ext = () => deviceCaller("extension/2.6.0").extension;

async function seedEntry(
  account: Account,
  date: string,
  values: Partial<typeof timeEntries.$inferInsert> = {},
) {
  const [row] = await db
    .insert(timeEntries)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      description: "Original",
      hours: "2",
      date: entryDateFromStr(date),
      ...values,
    })
    .returning();
  return row;
}

const load = (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

/** Create, update and delete through the extension on `date`. */
async function attempts(account: Account, date: string) {
  const entry = await seedEntry(account, date);
  const auth = { token: account.token, organizationId: account.orgId };
  return {
    entry,
    calls: [
      () =>
        ext().createTimeEntry({ ...auth, description: "Ny", hours: 1, date }),
      () => ext().updateTimeEntry({ ...auth, id: entry.id, hours: 5, date }),
      () => ext().deleteTimeEntry({ ...auth, id: entry.id }),
    ],
  };
}

async function expectRefused(account: Account, date: string) {
  const { entry, calls } = await attempts(account, date);
  for (const call of calls) {
    await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
  expect(await load(entry.id)).toMatchObject({ hours: entry.hours });
  expect(
    await db.query.timeEntries.findMany({
      where: eq(timeEntries.userId, account.userId),
    }),
  ).toHaveLength(1);
}

describe.skipIf(process.env.TT_DB_TESTS !== "1")(
  "the extension follows the shared edit rules",
  () => {
    it.each(["submitted", "approved"] as const)(
      "refuses changes in a week that is %s",
      async (status) => {
        const account = await seedAccount();
        await db.insert(timesheetWeeks).values({
          userId: account.userId,
          organizationId: account.orgId,
          weekStart: weekStartOf(TODAY),
          status,
        } as never);
        await expectRefused(account, TODAY);
      },
    );

    it("refuses an employee behind the rolling lock", async () => {
      const owner = await seedAccount();
      const member = await seedMember(owner);
      await db
        .update(organizations)
        .set({ timesheetLockAfterWeeks: 2 })
        .where(eq(organizations.id, owner.orgId));
      await expectRefused(member, OLD_DAY);
    });

    it("sends an approved entry back to approval when its hours change", async () => {
      const account = await seedAccount();
      const entry = await seedEntry(account, TODAY, {
        approvalStatus: "approved",
        approvedAt: new Date(),
        approvedBy: account.userId,
      });
      const auth = { token: account.token, organizationId: account.orgId };
      const same = { ...auth, id: entry.id, date: TODAY };

      await ext().updateTimeEntry({ ...same, hours: 2, description: "Tekst" });
      expect((await load(entry.id))?.approvalStatus).toBe("approved");

      await ext().updateTimeEntry({ ...same, hours: 8 });
      expect(await load(entry.id)).toMatchObject({
        approvalStatus: "pending",
        approvedAt: null,
        approvedBy: null,
      });
    });

    it("still answers a retry of a saved entry after the week was submitted", async () => {
      const account = await seedAccount();
      const input = {
        token: account.token,
        organizationId: account.orgId,
        description: "Ny",
        hours: 1,
        date: TODAY,
        clientEntryId: randomUUID(),
      };
      const first = await ext().createTimeEntry(input);
      await db.insert(timesheetWeeks).values({
        userId: account.userId,
        organizationId: account.orgId,
        weekStart: weekStartOf(TODAY),
        status: "submitted",
      } as never);
      expect((await ext().createTimeEntry(input)).id).toBe(first.id);
    });

    it("allows changes in an open week", async () => {
      const account = await seedAccount();
      for (const call of (await attempts(account, TODAY)).calls) await call();
    });

    it("refuses changes without a membership", async () => {
      const solo = await seedAccount();
      await db.delete(members).where(eq(members.userId, solo.userId));
      const entry = await seedEntry(solo, TODAY, { organizationId: null });
      const auth = { token: solo.token, id: entry.id };
      const refused = { code: "FORBIDDEN" };
      await expect(
        ext().updateTimeEntry({ ...auth, hours: 5, date: TODAY }),
      ).rejects.toMatchObject(refused);
      await expect(ext().deleteTimeEntry(auth)).rejects.toMatchObject(refused);
      expect(await load(entry.id)).toMatchObject({ hours: entry.hours });
    });
  },
);
