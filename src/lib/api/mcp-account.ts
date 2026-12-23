/**
 * What `whoami` answers: who and where the agent is working, and today's date
 * there.
 */
import { eq } from "drizzle-orm";
import { resolvePrimaryOrgId } from "@/lib/auth/active-org";
import { db } from "@/lib/db";
import { organizations, users } from "@/lib/db/schema";
import { getOrgRegion } from "@/lib/org/region.server";

const DEFAULT_TIME_ZONE = "Europe/Copenhagen";

/** YYYY-MM-DD in the time zone; an unknown zone falls back to the default */
function dateIn(timeZone: string): { today: string; timeZone: string } {
  try {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    return { today, timeZone };
  } catch {
    return dateIn(DEFAULT_TIME_ZONE);
  }
}

export async function describeAccount(
  userId: string,
  organizationId: string | undefined,
  scopes: string[],
) {
  const orgId =
    organizationId ?? (await resolvePrimaryOrgId({ db, userId })) ?? null;
  const [user, organization, region] = await Promise.all([
    db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { locale: true, timezone: true },
    }),
    orgId
      ? db.query.organizations.findFirst({
          where: eq(organizations.id, orgId),
          columns: { name: true },
        })
      : undefined,
    getOrgRegion(db, orgId),
  ]);
  return {
    userId,
    organizationId: orgId,
    organizationName: organization?.name ?? null,
    currency: region.currency,
    language: user?.locale || "da",
    ...dateIn(user?.timezone || DEFAULT_TIME_ZONE),
    scopes,
  };
}
