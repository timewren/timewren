import { eq } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { users } from "@/lib/db/schema";

/** Gælder spærringen nu? En spærring med udløb slutter af sig selv. */
export function hasActiveBan(user: {
  banned: boolean | null;
  banExpires: Date | null;
}): boolean {
  return !!user.banned && !(user.banExpires && user.banExpires <= new Date());
}

/**
 * Er kontoen spærret? Better Auth tjekker det kun ved login, så adgang med
 * nøgler og tokens skal selv spørge. En slettet konto tæller som spærret.
 */
export async function isUserBanned(
  db: Pick<typeof dbType, "query">,
  userId: string,
): Promise<boolean> {
  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { banned: true, banExpires: true },
  });
  return !user || hasActiveBan(user);
}
