import { and, eq } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { apiKeys } from "@/lib/db/schema";

/** Tilbagekalder brugerens API-nøgler i den org, medlemskabet ophører i. */
export async function revokeOrgApiKeys(
  db: Pick<typeof dbType, "update">,
  { userId, organizationId }: { userId: string; organizationId: string },
): Promise<void> {
  await db
    .update(apiKeys)
    .set({ isRevoked: true, revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.userId, userId),
        eq(apiKeys.organizationId, organizationId),
        eq(apiKeys.isRevoked, false),
      ),
    );
}
