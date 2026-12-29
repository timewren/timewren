/** Hvem må se en brugers profilbillede, mod en rigtig Postgres. */

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { members, users } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { visibleAvatar } from "./visible-avatar";

const enabled = process.env.TT_DB_TESTS === "1";

/** Giver kontoen sit eget billede, så et forkert opslag kan ses. */
async function withPicture<T extends Account>(account: T) {
  const image = `https://lh3.googleusercontent.com/a/${account.userId}`;
  await db.update(users).set({ image }).where(eq(users.id, account.userId));
  return { ...account, image };
}

describe.skipIf(!enabled)("visibleAvatar", () => {
  it("shows people their own picture and that of colleagues", async () => {
    const owner = await withPicture(await seedAccount());
    const member = await withPicture(await seedMember(owner));
    const see = (viewer: Account, target: Account) =>
      visibleAvatar(db, viewer.userId, target.userId);

    expect(await see(owner, owner)).toBe(owner.image);
    expect(await see(owner, member)).toBe(member.image);
    expect(await see(member, owner)).toBe(owner.image);
  });

  it("shows nothing to people in another organisation", async () => {
    const owner = await withPicture(await seedAccount());
    const stranger = await withPicture(await seedAccount());

    expect(await visibleAvatar(db, stranger.userId, owner.userId)).toBeNull();
    expect(await visibleAvatar(db, owner.userId, stranger.userId)).toBeNull();
  });

  it("finds a shared organisation among several, until it is left", async () => {
    const owner = await withPicture(await seedAccount());
    const guest = await seedAccount();
    const membership = `avatar-${randomUUID()}`;
    await db.insert(members).values({
      id: membership,
      organizationId: owner.orgId,
      userId: guest.userId,
      role: "member",
    });
    expect(await visibleAvatar(db, guest.userId, owner.userId)).toBe(
      owner.image,
    );

    await db.delete(members).where(eq(members.id, membership));
    expect(await visibleAvatar(db, guest.userId, owner.userId)).toBeNull();
  });

  it("shows all pictures to an admin, but not to a supporter", async () => {
    const target = await withPicture(await seedAccount());
    const staff = await seedAccount();
    const as = async (role: string) => {
      await db.update(users).set({ role }).where(eq(users.id, staff.userId));
      return visibleAvatar(db, staff.userId, target.userId);
    };
    expect(await as("supporter")).toBeNull();
    expect(await as("admin")).toBe(target.image);
  });

  it("gives null for an unknown user and a user without a picture", async () => {
    const owner = await seedAccount();
    expect(await visibleAvatar(db, owner.userId, owner.userId)).toBeNull();
    expect(await visibleAvatar(db, owner.userId, randomUUID())).toBeNull();
  });
});
