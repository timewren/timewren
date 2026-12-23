/**
 * Udvidelsens token-procedurer kræver et medlemskab, som resten af appen.
 */

import { randomInt, randomUUID } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
});

import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  clients,
  extensionTokens,
  members,
  prepaidPackages,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import {
  type Account,
  deviceCaller,
  seedAccount,
  seedMember,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const today = new Date().toISOString().slice(0, 10);

/** Kunde, projekt, klippekort og tidspost, som `by` selv har oprettet. */
async function seedWork(by: Account) {
  const scope = { userId: by.userId, organizationId: by.orgId };
  const [client] = await db
    .insert(clients)
    .values({ ...scope, name: "Kunde" } as never)
    .returning();
  const [project] = await db
    .insert(projects)
    .values({
      ...scope,
      clientId: client.id,
      name: "Projekt",
      status: "active",
      urlPatterns: ["example.test"],
    } as never)
    .returning();
  await db.insert(prepaidPackages).values({
    ...scope,
    name: "Kort",
    clientId: client.id,
    totalHours: "10.00",
    remainingHours: "10.00",
    hourlyRate: "900.00",
    totalValue: "9000.00",
    purchaseDate: new Date(),
  } as never);
  const [entry] = await db
    .insert(timeEntries)
    .values({
      ...scope,
      clientId: client.id,
      projectId: project.id,
      description: "Oprindelig",
      hours: "1.00",
      date: new Date(),
    } as never)
    .returning();
  return { projectId: project.id, entryId: entry.id };
}

/** Hvert kald, der læser eller skriver organisationens data med tokenet. */
function calls(token: string, work: { projectId: string; entryId: string }) {
  const ext = deviceCaller(
    "extension/2.9.1",
    `198.51.100.${randomInt(1, 250)}`,
  ).extension;
  return {
    getProjectsAndClients: () => ext.getProjectsAndClients({ token }),
    getUrlPatterns: () => ext.getUrlPatterns({ token }),
    matchUrlToProject: () =>
      ext.matchUrlToProject({ token, url: "https://example.test/x" }),
    getRecentEntries: () => ext.getRecentEntries({ token }),
    getTimeEntries: () => ext.getTimeEntries({ token, startDate: today }),
    getPrepaidPackages: () => ext.getPrepaidPackages({ token }),
    createTimeEntry: () =>
      ext.createTimeEntry({
        token,
        projectId: work.projectId,
        description: "Ny",
        hours: 1,
        date: today,
      }),
    createTask: () =>
      ext.createTask({ token, title: "Ny", projectId: work.projectId }),
    updateTimeEntry: () =>
      ext.updateTimeEntry({
        token,
        id: work.entryId,
        description: "Rettet",
        hours: 1,
        date: today,
      }),
    deleteTimeEntry: () => ext.deleteTimeEntry({ token, id: work.entryId }),
  };
}

const entryOf = (id: string) =>
  db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

const tokenOf = (id: string) =>
  db.query.extensionTokens.findFirst({ where: eq(extensionTokens.id, id) });

/** Fjerner medlemmet, som ejeren gør det på organisationssiden. */
async function removeMember(owner: Account, member: Account) {
  const { secret, authCookies } = await auth.$context;
  const sessionToken = `sess-token-${owner.userId}`;
  const cookie = `${authCookies.sessionToken.name}=${encodeURIComponent(
    `${sessionToken}.${await makeSignature(sessionToken, secret)}`,
  )}`;
  const row = await db.query.members.findFirst({
    where: and(
      eq(members.userId, member.userId),
      eq(members.organizationId, owner.orgId),
    ),
  });
  await auth.api.removeMember({
    headers: new Headers({ cookie }),
    body: { memberIdOrEmail: row?.id ?? "", organizationId: owner.orgId },
  });
}

describe.runIf(enabled)("extension: kræver medlemskab", () => {
  it("afviser alle kald på organisationens data uden medlemskab", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const work = await seedWork(member);
    const before = await calls(member.token, work).getProjectsAndClients();
    expect(JSON.stringify(before)).toContain("Projekt");

    await db.delete(members).where(eq(members.userId, member.userId));

    const outcome: Record<string, string> = {};
    const all = calls(member.token, work);
    for (const [name, call] of Object.entries(all)) {
      outcome[name] = await call().then(
        () => "ok",
        (error) => error.code,
      );
    }
    expect(outcome).toEqual(
      Object.fromEntries(Object.keys(all).map((name) => [name, "FORBIDDEN"])),
    );
    expect(await entryOf(work.entryId)).toMatchObject({
      description: "Oprindelig",
    });
  });

  it("tokenet spærres, når brugeren fjernes fra sin eneste organisation", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);

    await removeMember(owner, member);

    expect(await tokenOf(member.tokenId)).toMatchObject({ isRevoked: true });
    expect(await tokenOf(owner.tokenId)).toMatchObject({ isRevoked: false });
  });

  it("et medlem af en anden organisation arbejder videre dér", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const oldWork = await seedWork(member);
    const other = await seedAccount();
    await db.insert(members).values({
      id: randomUUID(),
      organizationId: other.orgId,
      userId: member.userId,
      role: "member",
    } as never);
    const newWork = await seedWork({ ...member, orgId: other.orgId });

    await removeMember(owner, member);

    expect(await tokenOf(member.tokenId)).toMatchObject({ isRevoked: false });
    const list = await calls(member.token, newWork).getProjectsAndClients();
    expect(list.projects.map((p) => p.id)).toEqual([newWork.projectId]);
    await expect(
      calls(member.token, oldWork).deleteTimeEntry(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await entryOf(oldWork.entryId)).toBeDefined();
    await calls(member.token, newWork).updateTimeEntry();
    expect(await entryOf(newWork.entryId)).toMatchObject({
      description: "Rettet",
    });
  });
});
