/**
 * Enterprise-procedurerne følger den organisation, brugeren har valgt, også
 * når brugeren er medlem af flere.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  absenceTypes,
  employeeProfiles,
  members,
  organizationModules,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  setActiveOrg,
  webCaller,
} from "../../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedEnterprise(account: Account, typeName: string) {
  await db.insert(organizationModules).values({
    organizationId: account.orgId,
    moduleKey: "enterprise",
    isAvailable: true,
    isEnabled: true,
  } as never);
  const [type] = await db
    .insert(absenceTypes)
    .values({ organizationId: account.orgId, name: typeName } as never)
    .returning();
  return type;
}

/** Brugeren bliver også almindelig medarbejder i `other`'s organisation. */
async function join(user: Account, other: Account) {
  await db.insert(members).values({
    id: randomUUID(),
    organizationId: other.orgId,
    userId: user.userId,
    role: "member",
    // Nyere end medlemskabet i brugerens egen organisation.
    createdAt: new Date(Date.now() + 60_000),
  } as never);
  await db.insert(employeeProfiles).values({
    organizationId: other.orgId,
    userId: user.userId,
    role: "member",
    employmentType: "full_time",
    weeklyHours: "37.0",
    workingDays: ["1", "2", "3", "4", "5"],
  } as never);
}

describe.runIf(enabled)("enterprise: valgt organisation", () => {
  it("læser og skriver i den valgte organisation, ikke den nyeste", async () => {
    const user = await seedAccount();
    const other = await seedAccount();
    const ownType = await seedEnterprise(user, "Egen type");
    const otherType = await seedEnterprise(other, "Anden type");
    await join(user, other);

    const web = webCaller(user);
    const names = async () =>
      (await web.enterprise.listTypes()).map((t) => t.name);
    const file = (absenceTypeId: string) =>
      web.enterprise.createRequest({
        absenceTypeId,
        startDate: "2027-02-01",
        endDate: "2027-02-01",
        note: "privat note",
      });

    expect(await names()).toEqual(["Egen type"]);
    await expect(file(otherType.id)).rejects.toThrow();
    await file(ownType.id);
    const requests = async (account: Account) =>
      JSON.stringify(await webCaller(account).enterprise.listRequests({}));
    expect(await requests(user)).toContain("privat note");
    expect(await requests(other)).not.toContain("privat note");

    await setActiveOrg(user.userId, other.orgId);
    expect(await names()).toEqual(["Anden type"]);
  });

  it("bruger rollen i den valgte organisation", async () => {
    const user = await seedAccount();
    const other = await seedAccount();
    await seedEnterprise(user, "Egen type");
    await seedEnterprise(other, "Anden type");
    await join(user, other);
    // Ejer i sin egen organisation, menigt medlem i den anden.
    const getHistory = () =>
      webCaller(user).enterprise.getProfileHistory({ id: randomUUID() });

    await expect(getHistory()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await setActiveOrg(user.userId, other.orgId);
    await expect(getHistory()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
