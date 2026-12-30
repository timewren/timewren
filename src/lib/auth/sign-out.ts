import type { GenericEndpointContext } from "better-auth";
import { APIError } from "better-auth/api";
import { pgErrorCode } from "@/lib/db/pg-errors";

/**
 * Afslutter sessionen, før better-auths `/sign-out` kører (`hooks.before` i
 * auth.ts). Lykkes det ikke, får kalderen en fejl, og browseren beholder
 * cookien, så næste forsøg kan lykkes.
 *
 * `internalAdapter` er better-auths interne del; sign-out.integration.test.ts
 * holder øje med den ved en opgradering.
 */
export async function endSessionBeforeSignOut(
  ctx: GenericEndpointContext,
): Promise<void> {
  const { authCookies, internalAdapter, secret } = ctx.context;
  const token = await ctx.getSignedCookie(
    authCookies.sessionToken.name,
    secret,
  );
  if (!token) return;
  let ended = false;
  try {
    await internalAdapter.deleteSession(token);
    // deleteSession siger ikke, om rækken blev slettet.
    ended = !(await internalAdapter.findSession(token));
    if (!ended) console.error("[Auth] Log ud fejlede: ikke slettet");
  } catch (error) {
    // Kun fejlkoden, aldrig fejlteksten.
    console.error("[Auth] Log ud fejlede:", pgErrorCode(error) ?? "ukendt");
  }
  if (!ended) {
    throw new APIError("SERVICE_UNAVAILABLE", {
      code: "SESSION_NOT_ENDED",
      message: "The sign-out could not be confirmed. Try again in a moment.",
    });
  }
}
