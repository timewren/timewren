/**
 * Hvilke sider må sende et kald med brugerens cookie? `SameSite=Lax` stopper
 * andre websteder, men ikke andre underdomæner. Better Auth tjekker selv sine
 * egne ruter; de øvrige cookie-baserede POST-ruter bruger kontrollen her.
 */
import { NextResponse } from "next/server";
import { tr } from "@/i18n/server-text";
import { getAppUrl } from "@/lib/config";
import { marketingUrlEnv } from "@/lib/runtime-env";
import { isAllowedCorsOrigin } from "./cors-origins";
import { deriveTrustedOrigins } from "./trusted-origins";

/** Er `origin` appens egen adresse eller den vært, kaldet er sendt til? */
export function isSameOrigin(origin: string, request: Request): boolean {
  try {
    const o = new URL(origin);
    if (o.origin === new URL(getAppUrl()).origin) return true;
    const host =
      request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    return !!host && o.host === host;
  } catch {
    return false;
  }
}

/**
 * Et kald med cookie fra en side, der ikke er betroet. Uden `Origin` (apps,
 * API-klienter) eller uden cookie er der ingen session at beskytte.
 */
export function hasForeignOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin || !request.headers.get("cookie")) return false;
  if (isSameOrigin(origin, request) || isAllowedCorsOrigin(origin)) {
    return false;
  }
  return !deriveTrustedOrigins({
    appUrl: getAppUrl(),
    marketingUrl: marketingUrlEnv(),
    trustedOriginsEnv: process.env.TRUSTED_ORIGINS,
    isDevelopment: process.env.NODE_ENV === "development",
  }).includes(origin);
}

/** 403-svaret til et kald fra en fremmed side, ellers null. */
export async function refuseForeignOrigin(
  request: Request,
): Promise<NextResponse | null> {
  if (!hasForeignOrigin(request)) return null;
  return NextResponse.json(
    { error: await tr("serverErrors", "api.invalidOrigin") },
    { status: 403 },
  );
}
