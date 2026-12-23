import { sql } from "drizzle-orm";
import { extensionTokens } from "@/lib/db/schema";
import { activeTokenWhere } from "@/lib/security/extension-token";
import { publicProcedure } from "../../trpc";

/**
 * Tokenet i `Authorization: Bearer <token>` (desktop 0.2.24, review-fund
 * #16; udvidelsen fra #1303). En tRPC-query er en GET, så et token i input
 * står i `?input=` og dermed i proxy- og adgangslogs. Mangler `token` i
 * input, lægges headerens token ind, før input valideres. Et token i input
 * vinder, så ældre klienter virker som før (overgangsperiode).
 */
export function bearerToken(headers: Headers | null | undefined): string {
  const header = headers?.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/** Tokenet fra input (vinder) eller headeren, som proceduren vil se det. */
function presentedToken(raw: unknown, bearer: string): string {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const { token } = raw as { token?: unknown };
    if (typeof token === "string" && token) return token;
  }
  return bearer;
}

type Db = typeof import("@/lib/db").db;

/**
 * Registrér brug af tokenet: `lastUsedAt` (forlænger det glidende udløb,
 * #1303) og `usageCount` (enhedslisten i web). Det er det eneste sted, et
 * token-kald skriver brug; procedurerne gør det ikke selv. Én skrivning pr.
 * vellykket kald og kun på et aktivt token, så brug aldrig genopliver et
 * udløbet. Må aldrig vælte eller forsinke kaldet.
 */
function recordTokenUse(database: Db, token: string): void {
  try {
    void Promise.resolve(
      database
        .update(extensionTokens)
        .set({
          lastUsedAt: new Date(),
          usageCount: sql`coalesce(${extensionTokens.usageCount}, 0) + 1`,
        })
        .where(activeTokenWhere(token)),
    ).catch(() => {});
  } catch {
    // Fx en test-db uden update: brugsstatistik er ikke kritisk.
  }
}

/**
 * `publicProcedure`, hvor input-feltet `token` kan komme fra headeren, og
 * hvor et vellykket kald tæller som brug af tokenet.
 */
export const tokenProcedure = publicProcedure.use(
  async ({ ctx, getRawInput, next }) => {
    const bearer = bearerToken(ctx.headers);
    const result = bearer
      ? await next({
          getRawInput: async () => {
            const raw = await getRawInput();
            if (raw === undefined || raw === null) return { token: bearer };
            if (typeof raw !== "object" || Array.isArray(raw)) return raw;
            const { token } = raw as { token?: unknown };
            return token ? raw : { ...raw, token: bearer };
          },
        })
      : await next();
    if (result.ok) {
      const token = presentedToken(
        await getRawInput().catch(() => null),
        bearer,
      );
      if (token) recordTokenUse(ctx.db, token);
    }
    return result;
  },
);
