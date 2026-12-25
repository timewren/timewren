import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { members, organizations, sessions } from "@/lib/db/schema";
import type { RequestMemo } from "@/lib/trpc/request-memo";
import { redactError } from "@/lib/utils/redact-error";
import { primaryMembershipOrder } from "./active-org";
import { isHostAuthEnabled, toBrandKey } from "./host-auth";

/**
 * En ny session uden valgt organisation lander i den primære
 * (`resolvePrimaryOrgId`). Har den ikke adgang, men en anden af brugerens
 * organisationer har, vælges den første af dem, så et medlem af et betalt team
 * ikke møder betalingsmuren (#1626).
 *
 * Valget står kun på sessionen. `resolvePrimaryOrgId`, `sessionOrganizationIdSql`
 * og `pickPrimaryMembership` må ikke afhænge af abonnementet: de bruges også af
 * synk, indgående mail, cron og webhooks, og et udløbet abonnement ville dér
 * flytte brugerens egne data over i teamets organisation.
 *
 * Kaster aldrig: ved en fejl er sessionen uændret, og login fortsætter.
 */
export async function selectOrgForNewSession({
  db,
  session,
  user,
  previousOrgId,
}: {
  db: typeof dbType;
  session: { id: string; activeOrganizationId?: unknown };
  user: { id: string; brand: string };
  /** Valgt i den session, den nye afløser (kodeskift med "luk andre sessioner"). */
  previousOrgId?: unknown;
}): Promise<void> {
  if (session.activeOrganizationId) return;
  try {
    const [primary, ...others] = await db
      .select({ id: members.organizationId, brand: organizations.brand })
      .from(members)
      .innerJoin(organizations, eq(organizations.id, members.organizationId))
      .where(eq(members.userId, user.id))
      .orderBy(...primaryMembershipOrder());
    // Har brugeren selv valgt den primære, bliver sessionen dér.
    if (!primary || primary.id === previousOrgId) return;

    // Multibrand: kun organisationer på kontoens brand, som ved invitationer.
    const candidates = others.filter(
      (org) =>
        !isHostAuthEnabled() ||
        toBrandKey(org.brand) === toBrandKey(user.brand),
    );
    if (candidates.length === 0) return;

    const memo: RequestMemo = new Map();
    if (await hasAccess(db, memo, user.id, primary.id)) return;
    for (const org of candidates) {
      if (!(await hasAccess(db, memo, user.id, org.id))) continue;
      await db
        .update(sessions)
        .set({ activeOrganizationId: org.id })
        .where(
          and(
            eq(sessions.id, session.id),
            isNull(sessions.activeOrganizationId),
          ),
        );
      return;
    }
  } catch (error) {
    console.error(
      "Failed to choose organization for new session:",
      user.id,
      redactError(error),
    );
  }
}

/** Samme regel som `hasActiveSubscription`; andre fejl kastes videre. */
async function hasAccess(
  db: typeof dbType,
  memo: RequestMemo,
  userId: string,
  orgId: string,
): Promise<boolean> {
  // Lazy: trpc.ts trækker hele tRPC-laget med.
  const { resolvePlanTier } = await import("@/lib/trpc/trpc");
  try {
    await resolvePlanTier({
      db,
      memo,
      session: { user: { id: userId } },
      orgId,
    });
    return true;
  } catch (error) {
    if (error instanceof TRPCError && error.code === "FORBIDDEN") return false;
    throw error;
  }
}
