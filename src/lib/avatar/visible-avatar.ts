import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { db as dbType } from "@/lib/db";
import { members, users } from "@/lib/db/schema";

type Db = typeof dbType;

async function shareOrganization(
  db: Db,
  viewerId: string,
  userId: string,
): Promise<boolean> {
  const viewer = alias(members, "viewer");
  const rows = await db
    .select({ id: members.id })
    .from(members)
    .innerJoin(viewer, eq(viewer.organizationId, members.organizationId))
    .where(and(eq(members.userId, userId), eq(viewer.userId, viewerId)))
    .limit(1);
  return rows.length > 0;
}

/** Rollen læses fra databasen, som i adminProcedure. */
async function isPlatformAdmin(db: Db, viewerId: string): Promise<boolean> {
  const [viewer] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, viewerId))
    .limit(1);
  return viewer?.role === "admin";
}

/**
 * Brugerens gemte billedadresse, hvis `viewerId` må se den: sin egen, en
 * kollegas i en fælles organisation, eller alles for en platform-admin.
 * null, når brugeren ikke findes, ikke har et billede eller ikke må ses.
 */
export async function visibleAvatar(
  db: Db,
  viewerId: string,
  userId: string,
): Promise<string | null> {
  const allowed =
    viewerId === userId ||
    (await shareOrganization(db, viewerId, userId)) ||
    (await isPlatformAdmin(db, viewerId));
  if (!allowed) return null;
  const [user] = await db
    .select({ image: users.image })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user?.image ?? null;
}
