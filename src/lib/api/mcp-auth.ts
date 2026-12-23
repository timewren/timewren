import { createHash } from "node:crypto";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { isUserBanned } from "@/lib/auth/banned";
import {
  hashOAuthToken,
  mcpResourceUrlForHost,
  mcpResourceUrls,
  OAUTH_TOKEN_PREFIX,
} from "@/lib/auth/mcp-oauth";
import { isOrgMember, mcpPlanDenial } from "@/lib/auth/mcp-oauth-access";
import { isUserOnOtherBrand } from "@/lib/auth/request-brand";
import { db } from "@/lib/db";
import { apiKeys } from "@/lib/db/schema";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { createRequestMemo } from "@/lib/trpc/request-memo";
import { checkApiAccountAccess } from "./account-gate";
import { apiSiteForHost } from "./api-site";
import { KEY_OWNER_LEFT_MESSAGE } from "./key-messages";
import { shouldRecordKeyUse } from "./last-used";

/**
 * verifyToken for the MCP endpoint. Accepts two kinds of Bearer tokens:
 *
 * - `tk_live_` API keys: mirrors the REST Bearer-key validation (hash, look
 *   up, reject revoked/expired keys) — unchanged.
 * - `tt_at_` OAuth access tokens (#912): issued by the oauth-provider plugin
 *   and bound to one organization on the consent screen.
 *
 * Returns an AuthInfo whose `extra` carries the resolved userId + orgId so
 * each tool can build a scoped tRPC caller. Returns undefined for any invalid
 * token (the adapter then responds 401).
 */
export async function verifyMcpToken(
  req: Request,
  bearerToken?: string,
): Promise<AuthInfo | undefined> {
  const host = req.headers.get("host");
  if (bearerToken?.startsWith(OAUTH_TOKEN_PREFIX.opaqueAccessToken)) {
    return verifyOAuthAccessToken(bearerToken, host);
  }
  if (!bearerToken?.startsWith("tk_live_")) return undefined;

  const keyHash = createHash("sha256").update(bearerToken).digest("hex");
  const keyRecord = await db.query.apiKeys.findFirst({
    where: eq(apiKeys.keyHash, keyHash),
  });

  if (!keyRecord || keyRecord.isRevoked) return undefined;
  if (keyRecord.expiresAt && keyRecord.expiresAt < new Date()) return undefined;
  if (await isUserBanned(db, keyRecord.userId)) return undefined;
  // Multibrand: som REST (middleware.ts) gælder en nøgle kun på kontoens eget
  // brand. Uden host-auth-flagene en no-op.
  if (await isUserOnOtherBrand(keyRecord.userId, host)) return undefined;

  // Fire-and-forget last-used update (don't block the request), throttlet
  // til én skrivning pr. interval (se last-used.ts).
  if (shouldRecordKeyUse(keyRecord)) {
    void db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, keyRecord.id))
      .catch(() => {});
  }

  const access =
    keyRecord.organizationId &&
    !(await isOrgMember(keyRecord.userId, keyRecord.organizationId))
      ? { accessDenied: KEY_OWNER_LEFT_MESSAGE }
      : await mcpKeyAccess(keyRecord.userId, keyRecord.organizationId);

  return {
    token: bearerToken,
    clientId: keyRecord.id,
    scopes: keyRecord.scopes ?? [],
    extra: {
      userId: keyRecord.userId,
      appName: keyRecord.name,
      organizationId: keyRecord.organizationId ?? undefined,
      locale: await getRecipientLocale({ userId: keyRecord.userId }),
      ...access,
    },
  };
}

/**
 * Samme kontoadgang som REST (account-gate.ts), men MCP kender ikke kaldets
 * værktøj, før protokollen er læst: modul slået fra afviser hele kaldet
 * (`accessDenied`, 403), manglende abonnement kun skrive-værktøjerne
 * (`writeDenied`, guardToolScopes), så læsning stadig virker. Fejler selve
 * abonnementsopslaget, lukkes kun skrivningerne; læsning skal ikke falde
 * med det.
 */
async function mcpKeyAccess(
  userId: string,
  organizationId: string | null,
): Promise<{ accessDenied?: string; writeDenied?: string }> {
  const memo = createRequestMemo();
  const read = await checkApiAccountAccess({
    userId,
    organizationId,
    access: "read",
    memo,
  });
  if (read) return { accessDenied: read.message };
  try {
    const write = await checkApiAccountAccess({
      userId,
      organizationId,
      access: "write",
      memo,
    });
    return write ? { writeDenied: write.message } : {};
  } catch {
    return {
      writeDenied:
        "The subscription could not be checked right now. Try again in a moment.",
    };
  }
}

interface StoredAccessToken {
  clientId: string;
  userId?: string | null;
  referenceId?: string | null;
  resources?: string[] | null;
  scopes: string[];
  expiresAt?: Date | string | null;
  revoked?: Date | string | null;
}

/**
 * Opaque OAuth access token → AuthInfo. Fail closed: the token must be
 * unrevoked and unexpired, belong to an enabled client, carry a user and the
 * organization chosen at consent, be issued for this MCP resource (or no
 * explicit resource), belong to an account on this host's brand, and the user
 * must still be a member of that org.
 *
 * A valid token whose org is not (or no longer) on a paying plan still
 * authenticates, but `extra.planDenied` carries the Danish reason so the
 * route answers 403 instead of 401 (re-authorizing would not help).
 */
async function verifyOAuthAccessToken(
  bearerToken: string,
  host: string | null,
): Promise<AuthInfo | undefined> {
  const raw = bearerToken.slice(OAUTH_TOKEN_PREFIX.opaqueAccessToken.length);
  if (!raw) return undefined;
  // Gennem better-auths adapter (samme lag som pluginet skriver med), så
  // modellen og kolonnerne altid matcher pluginets egne opslag.
  const { adapter } = await auth.$context;
  const row = await adapter.findOne<StoredAccessToken>({
    model: "oauthAccessToken",
    where: [{ field: "token", value: hashOAuthToken(raw) }],
  });
  if (!row || row.revoked) return undefined;
  const expiresAt = row.expiresAt ? new Date(row.expiresAt) : null;
  if (!expiresAt || expiresAt.getTime() <= Date.now()) return undefined;
  if (!row.userId || !row.referenceId) return undefined;
  if (await isUserOnOtherBrand(row.userId, host)) return undefined;
  const base = apiSiteForHost(host).appUrl.replace(/\/+$/, "");
  const resources = row.resources ?? [];
  if (
    resources.length > 0 &&
    !mcpResourceUrls(base).some((url) => resources.includes(url))
  ) {
    return undefined;
  }

  const client = await adapter.findOne<{
    name?: string | null;
    disabled?: boolean | null;
  }>({
    model: "oauthClient",
    where: [{ field: "clientId", value: row.clientId }],
  });
  if (!client || client.disabled) return undefined;

  if (!(await isOrgMember(row.userId, row.referenceId))) return undefined;
  if (await isUserBanned(db, row.userId)) return undefined;
  const planDenied = await mcpPlanDenial(row.userId, row.referenceId);

  return {
    token: bearerToken,
    clientId: row.clientId,
    scopes: row.scopes ?? [],
    expiresAt: Math.floor(expiresAt.getTime() / 1000),
    resource: new URL(mcpResourceUrlForHost(host, base)),
    extra: {
      userId: row.userId,
      appName: client.name ?? undefined,
      organizationId: row.referenceId,
      locale: await getRecipientLocale({ userId: row.userId }),
      authType: "oauth",
      ...(planDenied ? { planDenied } : {}),
    },
  };
}
