/**
 * Regler for extension-tokens (udvidelse, desktop, mobil, manuelle tokens).
 *
 * Glidende udløb (#1303): et token uden refresh-token (manuelt indsat eller
 * udstedt til udvidelsen) udløber, når det ikke er brugt i
 * `EXTENSION_TOKEN_IDLE_DAYS` dage. Hver brug sætter `lastUsedAt` og
 * forlænger dermed fristen. Ældre rækker uden `lastUsedAt` regnes fra
 * `createdAt`, så også tokens fra før reglen udløber, hvis de ligger ubrugte
 * hen. Enhedslogin-tokens (desktop 1.0, mobil) har deres egen korte levetid
 * i `expiresAt` og fornyes med refresh-tokenet (ext/device.ts), så for dem
 * gælder kun `expiresAt`.
 */
import {
  and,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { extensionTokens } from "@/lib/db/schema";
import { toUtcSql } from "@/lib/time/db-timestamp";
import {
  EXTENSION_TOKEN_IDLE_DAYS,
  EXTENSION_TOKEN_IDLE_MS,
} from "./extension-token-policy";
import { tokenLookup } from "./token-hash";

export { EXTENSION_TOKEN_IDLE_DAYS, EXTENSION_TOKEN_IDLE_MS };

/**
 * Shape-proxyen opdaterer `lastUsedAt` højst så ofte. Electrics long-poll
 * kalder ofte, og udløbet måles i dage. tRPC-kald skriver brug ved hvert
 * kald (bearer-token.ts), fordi de også tæller `usageCount`.
 */
export const EXTENSION_TOKEN_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Hvornår et token udløber, hvis det ikke bruges igen. `null` = ingen grænse
 * fra denne regel (enhedslogin-tokens, hvor kun `expiresAt` gælder).
 */
export function extensionTokenIdleExpiresAt(token: {
  lastUsedAt: Date | null;
  createdAt: Date;
  hasRefreshToken: boolean;
}): Date | null {
  if (token.hasRefreshToken) return null;
  const base = token.lastUsedAt ?? token.createdAt;
  return new Date(base.getTime() + EXTENSION_TOKEN_IDLE_MS);
}

/**
 * Hvornår tokenet holder op med at virke: det tidligste af `expiresAt` og
 * det glidende udløb. `null` = intet udløb (kan ikke ske for nye tokens).
 */
export function extensionTokenEffectiveExpiresAt(token: {
  lastUsedAt: Date | null;
  createdAt: Date;
  expiresAt: Date | null;
  hasRefreshToken: boolean;
}): Date | null {
  const idle = extensionTokenIdleExpiresAt(token);
  if (!idle) return token.expiresAt;
  if (!token.expiresAt) return idle;
  return token.expiresAt < idle ? token.expiresAt : idle;
}

/** Ikke ubrugt i mere end `EXTENSION_TOKEN_IDLE_DAYS` dage (se øverst). */
function notIdleWhere(now: Date): SQL {
  const idleSince = new Date(now.getTime() - EXTENSION_TOKEN_IDLE_MS);
  return or(
    isNotNull(extensionTokens.refreshTokenHash),
    gt(extensionTokens.lastUsedAt, idleSince),
    and(
      isNull(extensionTokens.lastUsedAt),
      gt(extensionTokens.createdAt, idleSince),
    ),
  ) as SQL;
}

/**
 * Where-klausul for et aktivt extension-token: matcher tokenet, er ikke
 * tilbagekaldt, er ikke udløbet (`expiresAt`) og er ikke ubrugt for længe.
 * Alle opslag af extension-tokens skal bruge den, så reglerne er ens.
 */
export function activeTokenWhere(token: string, now = new Date()): SQL {
  return and(
    tokenLookup(extensionTokens.tokenHash, token),
    activeTokenStateWhere(now),
  ) as SQL;
}

/**
 * Gyldighedsreglerne fra `activeTokenWhere` uden selve tokenstrengen: ikke
 * tilbagekaldt, ikke udløbet, ikke ubrugt for længe og kontoen ikke spærret.
 * Til opslag efter
 * rækkens id (SSE-strømmens løbende tjek), hvor strengen kan være roteret.
 */
export function activeTokenStateWhere(now = new Date()): SQL {
  return and(
    eq(extensionTokens.isRevoked, false),
    or(isNull(extensionTokens.expiresAt), gt(extensionTokens.expiresAt, now)),
    notIdleWhere(now),
    // En spærret konto mister også adgangen fra udvidelsen. Rå tabelnavn i
    // subquery'en: Drizzles relationelle queries omdøber kolonner.
    sql`NOT EXISTS (SELECT 1 FROM "user" u WHERE u.id = ${extensionTokens.userId} AND u.banned AND (u.ban_expires IS NULL OR u.ban_expires > ${toUtcSql(now)}::timestamp))`,
  ) as SQL;
}

/**
 * Where-klausul for at registrere brug af et aktivt token: kun når
 * `lastUsedAt` er ældre end `EXTENSION_TOKEN_TOUCH_INTERVAL_MS`. Et udløbet
 * token rammes aldrig, så brug kan ikke genoplive det.
 */
export function touchTokenWhere(token: string, now = new Date()): SQL {
  const touchBefore = new Date(
    now.getTime() - EXTENSION_TOKEN_TOUCH_INTERVAL_MS,
  );
  return and(
    activeTokenWhere(token, now),
    or(
      isNull(extensionTokens.lastUsedAt),
      lt(extensionTokens.lastUsedAt, touchBefore),
    ),
  ) as SQL;
}
