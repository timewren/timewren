/** Delte rapporter følger ejerens rolle i dag, og administratorer kan lukke dem. */
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "0".repeat(64);
});

import { db } from "@/lib/db";
import { members } from "@/lib/db/schema";
import { currentReportVisibility } from "@/lib/reports/current-visibility";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

const config = {
  filters: {
    dateRange: "thisMonth",
    clientIds: [],
    projectIds: [],
    tagIds: [],
  },
  grouping: "client",
  columns: ["date", "description", "hours"],
  branding: {},
} as never;

const share = (account: Account) =>
  webCaller(account).reports.createShareLink({ config, name: "Marts" });

const membership = (account: Account) =>
  and(
    eq(members.userId, account.userId),
    eq(members.organizationId, account.orgId),
  );

describe.runIf(enabled)("delte rapporter", () => {
  it("følger ejerens nuværende rolle", async () => {
    const owner = await seedAccount();
    const admin = await seedMember(owner, { role: "admin" });
    const stored = {
      userId: admin.userId,
      organizationId: owner.orgId,
      restrictToOwnEntries: false,
    };
    expect(await currentReportVisibility(db, stored)).toEqual({
      restrictToOwnEntries: false,
    });

    await db.update(members).set({ role: "member" }).where(membership(admin));
    expect(await currentReportVisibility(db, stored)).toEqual({
      restrictToOwnEntries: true,
    });

    await db.delete(members).where(membership(admin));
    expect(await currentReportVisibility(db, stored)).toBeNull();
  });

  it("kan lukkes af en administrator, men ikke af andre medlemmer", async () => {
    const owner = await seedAccount();
    const creator = await seedMember(owner);
    const colleague = await seedMember(owner);
    const outsider = await seedAccount();
    const link = await share(creator);

    for (const other of [colleague, outsider]) {
      expect(await webCaller(other).reports.listShareLinks()).toEqual([]);
      await expect(
        webCaller(other).reports.revokeShareLink({ id: link.id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    const [own] = await webCaller(creator).reports.listShareLinks();
    expect(own).toMatchObject({ id: link.id, url: link.url, createdBy: null });

    // Administratoren ser, at linket findes, men får ikke selve adressen.
    const [seen] = await webCaller(owner).reports.listShareLinks();
    expect(seen).toMatchObject({ id: link.id, url: null, token: null });
    expect(seen.createdBy).toBeTruthy();

    await webCaller(owner).reports.revokeShareLink({ id: link.id });
    expect(await webCaller(creator).reports.listShareLinks()).toEqual([]);
  });
});
