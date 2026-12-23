/**
 * Medarbejderimport: personer med en konto i forvejen bliver kun medlem ved
 * selv at acceptere en invitation.
 */

import { makeSignature } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
  return { sendInvite: vi.fn(async (_: { to: string }) => {}) };
});
vi.mock("@/lib/email/organization", () => ({
  sendOrganizationInviteEmail: mocks.sendInvite,
}));

import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  employeeProfiles,
  invitations,
  members,
  organizationModules,
  organizations,
  subscriptions,
  users,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "../../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

/** Web-caller med sessionscookien, som invitationen sendes med. */
async function signedInCaller(account: Account) {
  const { secret, authCookies } = await auth.$context;
  const token = `sess-token-${account.userId}`;
  const value = encodeURIComponent(
    `${token}.${await makeSignature(token, secret)}`,
  );
  return webCaller(
    account,
    new Headers({ cookie: `${authCookies.sessionToken.name}=${value}` }),
  );
}

async function seedCompany(maxSeats: number) {
  const owner = await seedAccount();
  await db.insert(organizationModules).values({
    organizationId: owner.orgId,
    moduleKey: "enterprise",
    isAvailable: true,
    isEnabled: true,
  } as never);
  await db
    .update(subscriptions)
    .set({ planTier: "business", maxSeats })
    .where(eq(subscriptions.organizationId, owner.orgId));
  return owner;
}

const emailOf = (account: Account) => `${account.userId}@device.test`;

const row = (email: string, role: "member" | "admin" = "member") => ({
  name: "Medarbejder",
  email,
  department: null,
  role,
  weeklyHours: 37,
  managerEmail: null,
  startDate: null,
});

const membership = (orgId: string, userId: string) =>
  db.query.members.findFirst({
    where: and(eq(members.organizationId, orgId), eq(members.userId, userId)),
  });

const invitationsIn = (orgId: string) =>
  db.query.invitations.findMany({
    where: eq(invitations.organizationId, orgId),
    columns: { email: true, role: true, status: true },
  });

describe.runIf(enabled)("enterprise.importEmployees", () => {
  beforeEach(() => mocks.sendInvite.mockClear());

  it("inviterer en person med konto i stedet for at melde dem ind", async () => {
    const owner = await seedCompany(10);
    const outsider = await seedAccount();
    const web = await signedInCaller(owner);

    const result = await web.enterprise.importEmployees({
      rows: [row(emailOf(outsider), "admin")],
    });

    expect(await membership(owner.orgId, outsider.userId)).toBeUndefined();
    expect(result).toMatchObject({
      created: [],
      skipped: [],
      invited: [emailOf(outsider)],
      errors: [],
    });
    expect(await invitationsIn(owner.orgId)).toEqual([
      { email: emailOf(outsider), role: "admin", status: "pending" },
    ]);
    expect(mocks.sendInvite).toHaveBeenCalledOnce();
    expect(mocks.sendInvite.mock.calls[0][0].to).toBe(emailOf(outsider));

    // Efter accept opretter samme import profilen.
    await db.insert(members).values({
      id: `accepted-${outsider.userId}`,
      organizationId: owner.orgId,
      userId: outsider.userId,
      role: "member",
    } as never);
    const again = await web.enterprise.importEmployees({
      rows: [row(emailOf(outsider))],
    });
    expect(again).toMatchObject({ created: [emailOf(outsider)], invited: [] });
  });

  it("inviterer igen, når den første invitation er udløbet", async () => {
    const owner = await seedCompany(10);
    const outsider = await seedAccount();
    const web = await signedInCaller(owner);
    const rows = [row(emailOf(outsider))];

    await web.enterprise.importEmployees({ rows });
    // En gyldig invitation spærrer stadig for en ny.
    const duplicate = await web.enterprise.importEmployees({ rows });
    expect(duplicate.invited).toEqual([]);
    expect(duplicate.errors.map((e) => e.email)).toEqual([emailOf(outsider)]);

    await db
      .update(invitations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(invitations.organizationId, owner.orgId));
    const renewed = await web.enterprise.importEmployees({ rows });

    expect(renewed).toMatchObject({
      invited: [emailOf(outsider)],
      errors: [],
    });
    expect(mocks.sendInvite).toHaveBeenCalledTimes(2);
  });

  it("overholder pladser og tilladte domæner", async () => {
    const outsider = await seedAccount();
    const full = await seedCompany(1);
    const domain = await seedCompany(10);
    await db
      .update(organizations)
      .set({ metadata: { allowedDomains: ["firma.test"] } } as never)
      .where(eq(organizations.id, domain.orgId));

    for (const owner of [full, domain]) {
      const web = await signedInCaller(owner);
      const result = await web.enterprise.importEmployees({
        rows: [row(emailOf(outsider))],
      });
      expect(result).toMatchObject({ created: [], invited: [] });
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].message).not.toBe("");
      expect(await invitationsIn(owner.orgId)).toEqual([]);
      expect(await membership(owner.orgId, outsider.userId)).toBeUndefined();
    }
    expect(mocks.sendInvite).not.toHaveBeenCalled();
  });

  it("opretter stadig nye adresser og profiler til medlemmer", async () => {
    const owner = await seedCompany(10);
    const member = await seedMember(owner);
    const fresh = `ny-${owner.userId}@device.test`;
    const web = await signedInCaller(owner);

    const result = await web.enterprise.importEmployees({
      rows: [row(fresh, "admin"), row(emailOf(member))],
    });

    expect(result).toMatchObject({
      created: [fresh, emailOf(member)],
      invited: [],
      errors: [],
    });
    const user = await db.query.users.findFirst({
      where: eq(users.email, fresh),
    });
    expect(await membership(owner.orgId, user?.id ?? "")).toMatchObject({
      role: "admin",
    });
  });

  it("en profil-admin kan ikke uddele admin i organisationen", async () => {
    const owner = await seedCompany(10);
    const hrAdmin = await seedMember(owner);
    await db.insert(employeeProfiles).values({
      organizationId: owner.orgId,
      userId: hrAdmin.userId,
      role: "admin",
      employmentType: "full_time",
      weeklyHours: "37.0",
      workingDays: ["1", "2", "3", "4", "5"],
    } as never);
    const outsider = await seedAccount();
    const fresh = `ny-${hrAdmin.userId}@device.test`;
    const web = await signedInCaller(hrAdmin);

    const result = await web.enterprise.importEmployees({
      rows: [row(fresh, "admin"), row(emailOf(outsider), "admin")],
    });

    const user = await db.query.users.findFirst({
      where: eq(users.email, fresh),
    });
    expect(await membership(owner.orgId, user?.id ?? "")).toMatchObject({
      role: "member",
    });
    // Invitationer kræver rettigheden i organisationen.
    expect(result.invited).toEqual([]);
    expect(result.errors.map((e) => e.email)).toEqual([emailOf(outsider)]);
    expect(await membership(owner.orgId, outsider.userId)).toBeUndefined();
  });

  it("fejler medlemskabet, bliver kontoen ikke efterladt", async () => {
    const owner = await seedCompany(10);
    const fresh = `ny-${owner.userId}@device.test`;
    const web = await signedInCaller(owner);
    // Databasen afviser medlemskabet for netop denne organisation.
    const check = `dbtest_no_member_${Date.now()}`;
    await db.execute(
      sql.raw(
        `alter table members add constraint ${check} check (organization_id <> '${owner.orgId}') not valid`,
      ),
    );
    const failed = await web.enterprise
      .importEmployees({ rows: [row(fresh)] })
      .finally(() =>
        db.execute(sql.raw(`alter table members drop constraint ${check}`)),
      );
    expect(failed.errors.map((e) => e.email)).toEqual([fresh]);
    expect(
      await db.query.users.findFirst({ where: eq(users.email, fresh) }),
    ).toBeUndefined();

    const again = await web.enterprise.importEmployees({ rows: [row(fresh)] });
    expect(again).toMatchObject({ created: [fresh], invited: [], errors: [] });
  });
});
