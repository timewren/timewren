import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { orglessForbiddenMessage } from "@/lib/auth/orgless";
import { db } from "@/lib/db";
import { desktopDevices } from "@/lib/db/schema";
import {
  authenticateDevice,
  deviceAuthErrorResponse,
} from "@/lib/desktop-auth";
import { resolveDesktopOrgId } from "@/lib/desktop-org";
import { desktopSyncCursor } from "@/lib/desktop-sync-cursor";
import { readDesktopEntities } from "@/lib/desktop-sync-read";
import { captureUnexpectedError } from "@/lib/utils/sentry";

/**
 * GET /api/desktop/sync/pull?since=2026-05-23T12:00:00Z
 *
 * Pull changes from the server since the given timestamp.
 *
 * Header: Authorization: Bearer <device-token>
 * Query: since - ISO timestamp of last sync
 *
 * Returns: {
 *   entities: [{ type, action, data }],
 *   serverTime: "..." // send back as `since`; a minute before this read began
 * }
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateDevice(request);
    const { userId, deviceId } = auth;

    const since = request.nextUrl.searchParams.get("since");
    if (!since) {
      return NextResponse.json(
        { error: "since parameter is required (ISO timestamp)" },
        { status: 400 },
      );
    }

    const sinceDate = new Date(since);
    if (Number.isNaN(sinceDate.getTime())) {
      return NextResponse.json(
        { error: "Invalid since timestamp" },
        { status: 400 },
      );
    }

    // Update device last sync time
    await db
      .update(desktopDevices)
      .set({ lastSyncAt: new Date() })
      .where(eq(desktopDevices.id, deviceId));

    const orgId = await resolveDesktopOrgId(userId);
    if (!orgId) {
      return NextResponse.json(
        { error: orglessForbiddenMessage() },
        { status: 403 },
      );
    }
    const readStartedAt = new Date();
    const entities = await readDesktopEntities(userId, orgId, sinceDate);

    return NextResponse.json({
      entities,
      serverTime: desktopSyncCursor(readStartedAt),
    });
  } catch (error) {
    const authResponse = deviceAuthErrorResponse(error);
    if (authResponse) return authResponse;
    console.error("[Desktop Sync Pull] Error:", error);
    captureUnexpectedError(error, { route: "/api/desktop/sync/pull" });
    return NextResponse.json({ error: "Sync pull failed" }, { status: 500 });
  }
}
