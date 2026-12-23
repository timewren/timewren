// Køb i appen (App Store / Google Play). Kontrakten med appen: se
// docs/ENTERPRISE-FEATURES.md og src/lib/store-billing/. Mørkt indtil
// STORE_BILLING_ENABLED=1.
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { st } from "@/i18n/sync-text";
import { accountBrand } from "@/lib/auth/account-brand";
import { assertCheckoutAvailable } from "@/lib/billing/assert-checkout";
import { members } from "@/lib/db/schema";
import { storeAccountTokenForUser } from "@/lib/store-billing/account-token";
import { getAppleVerifier } from "@/lib/store-billing/apple";
import { getGooglePlayClient } from "@/lib/store-billing/google";
import { productsForBrand } from "@/lib/store-billing/products";
import { revenueConfig } from "@/lib/store-billing/revenuecat";
import {
  isStoreBillingEnabled,
  type PurchaseBlockReason,
  purchaseEligibility,
  verifyApplePurchase,
  verifyGooglePurchase,
} from "@/lib/store-billing/service";
import { currentFromRow } from "@/lib/store-billing/state";
import { protectedProcedure, router } from "../trpc";
import { resolveActiveSubscription } from "./subscription";

function assertEnabled() {
  if (!isStoreBillingEnabled()) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: st("storeBilling.notAvailable"),
    });
  }
}

export const storeBillingRouter = router({
  config: protectedProcedure
    .input(z.object({ revenueCat: z.literal(true) }).optional())
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const brand = await accountBrand(ctx.db, userId);
      const rc = revenueConfig(brand);
      const enabled =
        isStoreBillingEnabled() &&
        (brand === "timetrack" || (!!rc && !!input?.revenueCat));
      const governing = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
        { stripe: brand === "timewren" },
      );
      const eligibility = enabled
        ? await purchaseEligibility(ctx.db, ctx.orgId, userId)
        : null;
      const storeStatus = eligibility?.row?.storeStatus;
      const suspended =
        storeStatus === "paused" || storeStatus === "billing_retry";
      let block: PurchaseBlockReason | "store_suspended" | null =
        eligibility?.block?.reason ?? (suspended ? "store_suspended" : null);
      // The webhook carries a user ID but no current organization.
      if (input?.revenueCat && !block && !eligibility?.row?.organizationId) {
        const orgs = await ctx.db.query.members.findMany({
          where: eq(members.userId, userId),
          columns: { organizationId: true },
          limit: 2,
        });
        if (
          orgs.length > 1 ||
          (orgs.length === 1 && orgs[0].organizationId !== ctx.orgId)
        )
          block = "other_organization";
      }
      return {
        enabled,
        accountToken: storeAccountTokenForUser(userId),
        revenueCatUserId: enabled && rc ? userId : null,
        products: productsForBrand(brand).map((p) => ({ ...p })),
        current: currentFromRow(governing),
        // Ud over kontrakten (additivt): så appen kan skjule købsknapper FØR
        // brugeren betaler, i stedet for at serveren afviser bagefter.
        canPurchase: enabled && !block,
        purchaseBlockedReason: enabled ? block : ("disabled" as const),
      };
    }),

  verifyApple: protectedProcedure
    .input(z.object({ signedTransaction: z.string().min(1).max(20_000) }))
    .mutation(async ({ ctx, input }) => {
      assertEnabled();
      await assertCheckoutAvailable(ctx.db, ctx.session.user.id);
      return verifyApplePurchase(ctx.db, {
        userId: ctx.session.user.id,
        orgId: ctx.orgId,
        signedTransaction: input.signedTransaction,
        verifier: getAppleVerifier(),
      });
    }),

  verifyGoogle: protectedProcedure
    .input(
      z.object({
        productId: z.string().min(1).max(100),
        purchaseToken: z.string().min(1).max(4_000),
        /** Appens pakkenavn (nye builds). Uden den prøves de tilladte apps. */
        packageName: z.string().min(1).max(200).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertEnabled();
      await assertCheckoutAvailable(ctx.db, ctx.session.user.id);
      return verifyGooglePurchase(ctx.db, {
        userId: ctx.session.user.id,
        orgId: ctx.orgId,
        productId: input.productId,
        purchaseToken: input.purchaseToken,
        packageName: input.packageName,
        client: getGooglePlayClient(),
      });
    }),
});
