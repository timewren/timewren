import { NextResponse } from "next/server";
import { latestDesktopRelease } from "@/lib/desktop-latest-release";

export const dynamic = "force-dynamic";

/**
 * Seneste desktop-version og downloadlinks til download-knapperne
 * (useLatestDesktopRelease). Offentlig: svaret er det samme for alle.
 */
export async function GET() {
  const release = await latestDesktopRelease();
  if (!release) {
    return NextResponse.json({ error: "Release unavailable" }, { status: 503 });
  }
  return NextResponse.json(release);
}
