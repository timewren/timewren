/**
 * Fravær: en rettet anmodning følger samme regler som en ny, HR registrerer
 * kun fravær i egen organisation, og en nedgraderet admin mister sin adgang i enterprise.
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  absenceRequests,
  absenceTypes,
  employeeProfiles,
  organizationModules,
  vacationBalances,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedProfile(account: Account, role: string) {
  await db
    .insert(organizationModules)
    .values({
      organizationId: account.orgId,
      moduleKey: "enterprise",
      isAvailable: true,
      isEnabled: true,
    })
    .onConflictDoNothing();
  await db.insert(employeeProfiles).values({
    userId: account.userId,
    organizationId: account.orgId,
    role,
    employmentType: "full_time",
    weeklyHours: "37.0",
    workingDays: ["1", "2", "3", "4", "5"],
  } as never);
}

async function seedType(
  account: Account,
  values: Partial<typeof absenceTypes.$inferInsert> = {},
) {
  const [row] = await db
    .insert(absenceTypes)
    .values({
      organizationId: account.orgId,
      name: "Ferie",
      category: "vacation",
      deductsVacation: true,
      ...values,
    })
    .returning();
  return row;
}

describe.skipIf(!enabled)("fravær: ret en anmodning", () => {
  it("genberegner feriefradraget og afviser det, saldoen ikke rækker til", async () => {
    const owner = await seedAccount();
    await seedProfile(owner, "admin");
    const type = await seedType(owner);
    const other = await seedType(owner, {
      name: "Andet",
      category: "other",
      deductsVacation: false,
    });
    const caller = webCaller(owner).enterprise;
    // Mandag 1. juni 2026; ikke-ferie trækker intet
    const created = await caller.createRequest({
      absenceTypeId: other.id,
      startDate: "2026-06-01",
      endDate: "2026-06-01",
    });
    expect(created.deductedDays).toBeNull();

    const [balance] = await db
      .select()
      .from(vacationBalances)
      .where(eq(vacationBalances.userId, owner.userId));
    expect(balance).toBeUndefined();

    // Mange dage: mere end nogen saldo rækker til
    await expect(
      caller.updateRequest({
        id: created.id,
        absenceTypeId: type.id,
        endDate: "2026-12-31",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const updated = await caller.updateRequest({
      id: created.id,
      absenceTypeId: type.id,
      endDate: "2026-06-02",
    });
    expect(Number(updated.totalDays)).toBe(2);
    expect(Number(updated.deductedDays)).toBeGreaterThan(0);
  });

  it("afviser slutdato før startdato og overlap med eget fravær", async () => {
    const owner = await seedAccount();
    await seedProfile(owner, "admin");
    const type = await seedType(owner, {
      name: "Andet",
      category: "other",
      deductsVacation: false,
    });
    const caller = webCaller(owner).enterprise;
    const first = await caller.createRequest({
      absenceTypeId: type.id,
      startDate: "2026-06-08",
      endDate: "2026-06-08",
    });
    await caller.createRequest({
      absenceTypeId: type.id,
      startDate: "2026-06-10",
      endDate: "2026-06-10",
    });
    await expect(
      caller.updateRequest({ id: first.id, endDate: "2026-06-01" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.updateRequest({ id: first.id, endDate: "2026-06-11" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe.skipIf(!enabled)("fravær: roller", () => {
  async function seedHrWorld() {
    const owner = await seedAccount();
    await seedProfile(owner, "admin");
    const hr = await seedMember(owner);
    await seedProfile(hr, "hr");
    const colleague = await seedMember(owner);
    await seedProfile(colleague, "member");
    const stranger = await seedAccount();
    await seedProfile(stranger, "admin");
    const values = {
      name: "Sygdom",
      category: "sickness",
      deductsVacation: false,
    };
    const type = await seedType(owner, values);
    const strangerType = await seedType(stranger, values);
    return { owner, hr, colleague, stranger, type, strangerType };
  }

  it("HR registrerer og raskmelder fravær for en kollega", async () => {
    const { hr, colleague, type } = await seedHrWorld();
    const caller = webCaller(hr).enterprise;
    const created = await caller.createRequest({
      absenceTypeId: type.id,
      startDate: "2026-06-08",
      userId: colleague.userId,
    });
    expect(created.userId).toBe(colleague.userId);
    const ended = await caller.reportWell({
      requestId: created.id,
      lastSickDate: "2026-06-09",
    });
    expect(ended.endDate).toBe("2026-06-09");
    await expect(
      caller.getVacationBalance({ userId: colleague.userId }),
    ).resolves.toBeInstanceOf(Array);
    await expect(
      caller.listVacationLedger({ userId: colleague.userId }),
    ).resolves.toBeInstanceOf(Array);
    // Godkendelse er fortsat ikke HR's
    await expect(
      caller.approveRequest({ id: created.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("HR kan ikke røre fravær i en anden organisation", async () => {
    const { hr, stranger, type, strangerType } = await seedHrWorld();
    const foreign = await webCaller(stranger).enterprise.createRequest({
      absenceTypeId: strangerType.id,
      startDate: "2026-06-08",
    });
    const caller = webCaller(hr).enterprise;
    for (const absenceTypeId of [type.id, strangerType.id]) {
      await expect(
        caller.createRequest({
          absenceTypeId,
          startDate: "2026-06-15",
          userId: stranger.userId,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    await expect(
      caller.reportWell({ requestId: foreign.id, lastSickDate: "2026-06-09" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller.getVacationBalance({ userId: stranger.userId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller.listVacationLedger({ userId: stranger.userId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Intet skrevet om den fremmede i HR's organisation
    const balances = await db
      .select({ orgId: vacationBalances.organizationId })
      .from(vacationBalances)
      .where(eq(vacationBalances.userId, stranger.userId));
    expect(balances.filter((row) => row.orgId === hr.orgId)).toEqual([]);
    const rows = await db
      .select({ id: absenceRequests.id, endDate: absenceRequests.endDate })
      .from(absenceRequests)
      .where(eq(absenceRequests.userId, stranger.userId));
    expect(rows).toEqual([{ id: foreign.id, endDate: null }]);
  });

  it("et fjernet medlems anmodninger kan stadig behandles", async () => {
    const { owner, colleague, type } = await seedHrWorld();
    const sick = webCaller(colleague).enterprise;
    const approved = await sick.createRequest({
      absenceTypeId: type.id,
      startDate: "2026-06-01",
      endDate: "2026-06-01",
    });
    const rejected = await sick.createRequest({
      absenceTypeId: type.id,
      startDate: "2026-06-08",
    });
    // Som afterRemoveMember: profilen slettes, anmodningerne bliver liggende
    await db
      .delete(employeeProfiles)
      .where(eq(employeeProfiles.userId, colleague.userId));
    const caller = webCaller(owner).enterprise;
    await expect(
      caller.reportWell({
        requestId: rejected.id,
        lastSickDate: "2026-06-09",
      }),
    ).resolves.toMatchObject({ endDate: "2026-06-09" });
    await expect(
      caller.rejectRequest({ id: rejected.id }),
    ).resolves.toMatchObject({ status: "rejected" });
    await expect(
      caller.approveRequest({ id: approved.id }),
    ).resolves.toMatchObject({ status: "approved" });
  });

  it("en nedgraderet admin mister admin-rollen på sin profil", async () => {
    const owner = await seedAccount();
    const admin = await seedMember(owner, { role: "admin" });
    await seedProfile(admin, "admin");
    const ctx = await auth.$context;
    const plugin = ctx.options.plugins?.find((p) => p.id === "organization") as
      | {
          options?: {
            organizationHooks?: {
              afterUpdateMemberRole?: (data: unknown) => Promise<void>;
            };
          };
        }
      | undefined;
    const hook = plugin?.options?.organizationHooks?.afterUpdateMemberRole;
    expect(hook).toBeTypeOf("function");
    const profileRole = async () =>
      (
        await db
          .select({ role: employeeProfiles.role })
          .from(employeeProfiles)
          .where(
            and(
              eq(employeeProfiles.userId, admin.userId),
              eq(employeeProfiles.organizationId, admin.orgId),
            ),
          )
      )[0].role;
    const member = {
      userId: admin.userId,
      organizationId: admin.orgId,
      role: "member",
    };
    // En ændring, der ikke er en nedgradering fra admin, rører ikke profilen
    await hook?.({ member, previousRole: "member" });
    expect(await profileRole()).toBe("admin");
    await hook?.({ member, previousRole: "admin" });
    expect(await profileRole()).toBe("member");
  });
});
