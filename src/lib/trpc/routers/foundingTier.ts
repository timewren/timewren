import { resolveActiveSubscription } from "@/lib/billing/governing-subscription";
import { FOUNDING_MEMBER } from "@/lib/config";
import { protectedProcedure, router } from "../trpc";

export const foundingTierRouter = router({
  /**
   * Protected: founding member status of the subscription that a purchase
   * would use. The discount belongs to that subscription, not to the person.
   */
  getMyTier: protectedProcedure.query(async ({ ctx }) => {
    const sub = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      ctx.session.user.id,
    );

    if (sub?.foundingTier !== "founding_member") return null;

    return {
      key: "founding_member" as const,
      label: FOUNDING_MEMBER.label,
      discountPercent: sub.discountPercent ?? FOUNDING_MEMBER.discountPercent,
      discountForever: FOUNDING_MEMBER.discountForever,
      discountExpiresAt: sub.discountExpiresAt,
    };
  }),
});
