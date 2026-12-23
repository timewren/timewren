import { eq } from "drizzle-orm";
import type { db as DbClient } from "@/lib/db";
import { companyProfiles, users } from "@/lib/db/schema";

/**
 * Svaradressen på en mail til en slutkunde: firmaets mail fra virksomheds-
 * profilen, ellers brugerens egen, som på fakturamailen. Uden den går kundens
 * svar til TimeTracks noreply-adresse.
 */
export async function customerReplyTo(
  db: Pick<typeof DbClient, "query">,
  sender: { userId: string; organizationId?: string | null },
): Promise<string | undefined> {
  const profile = await db.query.companyProfiles.findFirst({
    where: sender.organizationId
      ? eq(companyProfiles.organizationId, sender.organizationId)
      : eq(companyProfiles.userId, sender.userId),
    columns: { email: true },
  });
  if (profile?.email) return profile.email;
  const user = await db.query.users.findFirst({
    where: eq(users.id, sender.userId),
    columns: { email: true },
  });
  return user?.email ?? undefined;
}
