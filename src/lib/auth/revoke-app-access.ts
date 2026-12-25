import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import {
  apiKeys,
  desktopDevices,
  deviceAuthCodes,
  extensionTokens,
  oauthAccessTokens,
  oauthConsents,
  oauthRefreshTokens,
} from "@/lib/db/schema";

/**
 * Logger brugerens apps ud: desktop-enheder, udvidelses- og enhedstokens og
 * forbundne AI-apps (MCP). De har egne tokens og følger ikke web-sessionerne.
 *
 * API-nøgler er ikke med. De bruges af integrationer uden et login, som ville
 * stoppe uden varsel; mailen om den nye adgangskode siger, at de stadig virker.
 */
export async function revokeAppAccess(
  db: Pick<typeof dbType, "transaction">,
  userId: string,
): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    // Koder fra en igangværende godkendelse kan ellers stadig veksles. Skal
    // komme før tokens: en veksling i gang holder koden, til dens token er gemt.
    await tx
      .update(deviceAuthCodes)
      .set({ usedAt: now })
      .where(
        and(eq(deviceAuthCodes.userId, userId), isNull(deviceAuthCodes.usedAt)),
      );
    await tx
      .update(extensionTokens)
      .set({ isRevoked: true, revokedAt: now })
      .where(
        and(
          eq(extensionTokens.userId, userId),
          // Kolonnen kan være null, som også er et aktivt token.
          or(
            eq(extensionTokens.isRevoked, false),
            isNull(extensionTokens.isRevoked),
          ),
        ),
      );
    // Et desktop-token virker kun, så længe enheden er registreret.
    await tx.delete(desktopDevices).where(eq(desktopDevices.userId, userId));
    await tx
      .update(oauthAccessTokens)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthAccessTokens.userId, userId),
          isNull(oauthAccessTokens.revoked),
        ),
      );
    await tx
      .update(oauthRefreshTokens)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthRefreshTokens.userId, userId),
          isNull(oauthRefreshTokens.revoked),
        ),
      );
    await tx.delete(oauthConsents).where(eq(oauthConsents.userId, userId));
  });
}

/** Har brugeren API-nøgler, der stadig virker? */
export async function hasActiveApiKeys(
  db: Pick<typeof dbType, "select">,
  userId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.userId, userId),
        eq(apiKeys.isRevoked, false),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
