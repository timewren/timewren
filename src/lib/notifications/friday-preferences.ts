import { and, eq } from "drizzle-orm";
import type { db } from "@/lib/db";
import {
  orgNotificationSettings,
  userNotificationPreferences,
} from "@/lib/db/schema";
import { effectiveUserMatrix } from "./bus/preferences";

export async function fridayPreference(
  database: typeof db,
  userId: string,
  orgId: string | null,
  setting: boolean | null,
) {
  if (setting !== null || !orgId) return setting ?? false;
  const [org, user] = await Promise.all([
    database.query.orgNotificationSettings.findFirst({
      where: eq(orgNotificationSettings.organizationId, orgId),
      columns: { channelDefaults: true },
    }),
    database.query.userNotificationPreferences.findFirst({
      where: and(
        eq(userNotificationPreferences.userId, userId),
        eq(userNotificationPreferences.organizationId, orgId),
      ),
      columns: { preferences: true },
    }),
  ]);
  return effectiveUserMatrix(org?.channelDefaults, user?.preferences).reminder
    .push;
}
