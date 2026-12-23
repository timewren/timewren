import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { orglessForbiddenMessage } from "@/lib/auth/orgless";
import { db } from "@/lib/db";
import { desktopDevices, organizations, users } from "@/lib/db/schema";
import {
  authenticateDevice,
  deviceAuthErrorResponse,
} from "@/lib/desktop-auth";
import { resolveDesktopOrgId } from "@/lib/desktop-org";
import { desktopSyncCursor } from "@/lib/desktop-sync-cursor";
import { readDesktopEntities } from "@/lib/desktop-sync-read";
import { captureUnexpectedError } from "@/lib/utils/sentry";

/**
 * GET /api/desktop/sync/full
 *
 * Full sync: returns ALL data for the user (first-time sync).
 * Same format as pull but includes everything.
 *
 * Header: Authorization: Bearer <device-token>
 *
 * Returns: {
 *   entities: [{ type, action: "create", data }],
 *   serverTime: "..." // send back as `since`; a minute before this read began
 * }
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateDevice(request);
    const { userId, deviceId } = auth;

    // Update device last sync time
    await db
      .update(desktopDevices)
      .set({ lastSyncAt: new Date() })
      .where(eq(desktopDevices.id, deviceId));

    // 0. User profile data (name, email, hourly rate, org info)
    const [userRow] = await db
      .select({
        name: users.name,
        email: users.email,
        defaultHourlyRate: users.defaultHourlyRate,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    // Look up the user's primary organization — deterministisk, samme regel
    // som tRPC og de øvrige sync-ruter (se resolveDesktopOrgId).
    const orgId = await resolveDesktopOrgId(userId);
    if (!orgId) {
      return NextResponse.json(
        { error: orglessForbiddenMessage() },
        { status: 403 },
      );
    }
    const [org] = orgId
      ? await db
          .select({ name: organizations.name })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .limit(1)
      : [];

    const userProfile: Record<string, unknown> = {};
    if (userRow) {
      userProfile.name = userRow.name;
      userProfile.email = userRow.email;
      userProfile.defaultHourlyRate = userRow.defaultHourlyRate;
    }
    if (org) {
      userProfile.organizationName = org.name;
    }

    const readStartedAt = new Date();
    const entities = await readDesktopEntities(userId, orgId);

    return NextResponse.json({
      entities,
      serverTime: desktopSyncCursor(readStartedAt),
      userProfile,
    });
  } catch (error) {
    const authResponse = deviceAuthErrorResponse(error);
    if (authResponse) return authResponse;
    console.error("[Desktop Sync Full] Error:", error);
    captureUnexpectedError(error, { route: "/api/desktop/sync/full" });
    return NextResponse.json({ error: "Full sync failed" }, { status: 500 });
  }
}
