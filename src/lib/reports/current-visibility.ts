import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import { getOrgRole } from "@/lib/trpc/middleware/org-role";

/**
 * Delte links og planlagte rapporter gemmer, hvad ejeren måtte se, da de blev
 * oprettet. Ejerens adgang i dag sætter loftet: `null` når ejeren er ude af
 * organisationen, og kun egne poster når ejeren ikke længere er owner/admin.
 */
export async function currentReportVisibility(
  db: PostgresJsDatabase<typeof schema>,
  owner: {
    userId: string;
    organizationId: string | null;
    restrictToOwnEntries: boolean;
  },
): Promise<{ restrictToOwnEntries: boolean } | null> {
  if (!owner.organizationId) {
    return { restrictToOwnEntries: owner.restrictToOwnEntries };
  }
  const role = await getOrgRole(db, owner.userId, owner.organizationId);
  if (!role) return null;
  return {
    restrictToOwnEntries:
      owner.restrictToOwnEntries || (role !== "owner" && role !== "admin"),
  };
}
