"use client";

import { useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { OnboardingModal } from "@/components/onboarding/OnboardingModal";
import { ErrorState } from "@/components/ui/ErrorState";
import { readCampaignCookie } from "@/lib/billing/campaign-codes";
import { resolveSignupPlanTier } from "@/lib/billing/signup-plan";
import { trpc } from "@/providers/trpc-provider";

/**
 * Timer-first-onboarding (#91/#173): ingen wizard i den kritiske vej.
 *
 * En ny bruger lander direkte på Hjem. Prøveperioden startes i baggrunden
 * på den plan brugeren kom fra (?plan= / ?ref=segment-*, ellers Selvstændig)
 * med en evt. kampagnekode fra link-cookien — præcis som wizard'ens
 * forvalg. Virksomhedsoplysninger spørges der først om, når de skal bruges
 * (første faktura); planen kan skiftes under Indstillinger → Abonnement.
 *
 * TimeWren starter på Gratis. Dashboardet viser planerne senere.
 *
 * Fejler opstarten, vises den gamle wizard som sikkerhedsnet, så ingen
 * bruger kan ende uden abonnement eller fast i en halv tilstand.
 */
export function TimerFirstOnboarding({
  loadingFallback,
}: {
  loadingFallback?: ReactNode;
}) {
  const searchParams = useSearchParams();
  const utils = trpc.useUtils();
  const [failed, setFailed] = useState(false);
  const startedRef = useRef(false);

  // Org-bevidst opslag: en inviteret admin i en org med abonnement må ikke
  // få en ekstra prøve oven i org'ens (#91-review)
  const providerQuery = trpc.subscription.billingEnabled.useQuery(undefined, {
    staleTime: Number.POSITIVE_INFINITY,
  });
  const subscriptionQuery = trpc.subscription.getDetails.useQuery();
  const roleQuery = trpc.organization.getMyRole.useQuery();
  const planOptionsQuery = trpc.onboarding.planOptions.useQuery();
  const { data: subscription, isSuccess: subscriptionLoaded } =
    subscriptionQuery;
  const { data: myRole, isSuccess: roleLoaded } = roleQuery;
  const { data: planOptions, isSuccess: planOptionsLoaded } = planOptionsQuery;

  const createSubscription = trpc.onboarding.createSubscription.useMutation();
  const complete = trpc.onboarding.complete.useMutation();
  const dismissBanner = trpc.user.dismissBanner.useMutation();

  const ready =
    providerQuery.isSuccess &&
    subscriptionLoaded &&
    roleLoaded &&
    planOptionsLoaded;

  useEffect(() => {
    if (!ready || startedRef.current) return;
    startedRef.current = true;

    // Almindelige org-medlemmer: organisationen ejer abonnementet (#172)
    const isOrgMember = !!myRole && !myRole.isSolo && !myRole.canManage;
    const signupTier = resolveSignupPlanTier({
      plan: searchParams.get("plan"),
      ref: searchParams.get("ref"),
    });
    const planTier =
      signupTier === "privat" && !planOptions?.privatAvailable
        ? "solo"
        : (signupTier ?? "solo");

    (async () => {
      try {
        if (!isOrgMember && !subscription) {
          await createSubscription.mutateAsync({
            billingCycle: "monthly",
            planTier,
            isEffihubMigrant: false,
            promoCode: readCampaignCookie() ?? undefined,
          });
        }
        // A successful completion can immediately refetch the profile via
        // MutationCache. Persist the tour dismissal before that can happen.
        await dismissBanner
          .mutateAsync({ key: "guided-tour" })
          .catch(() => undefined);
        await Promise.all([
          utils.onboarding.getSubscription.invalidate(),
          utils.subscription.getDetails.invalidate(),
        ]);
        await complete.mutateAsync();
        await Promise.all([
          utils.user.getProfile.invalidate(),
          utils.onboarding.getProgress.invalidate(),
        ]);
      } catch (error) {
        console.error("Timer-first onboarding fejlede:", error);
        setFailed(true);
      }
    })();
  }, [
    ready,
    myRole,
    subscription,
    planOptions,
    searchParams,
    createSubscription,
    complete,
    dismissBanner,
    utils,
  ]);

  if (failed) return <OnboardingModal />;
  const failedQueries = [
    providerQuery,
    subscriptionQuery,
    roleQuery,
    planOptionsQuery,
  ].filter((query) => query.isError);
  if (failedQueries.length > 0) {
    return (
      <div
        className={
          loadingFallback ? "grid min-h-screen place-items-center p-4" : "p-4"
        }
      >
        <ErrorState
          isRetrying={failedQueries.some((query) => query.isFetching)}
          onRetry={() => {
            for (const query of failedQueries) void query.refetch();
          }}
        />
      </div>
    );
  }
  return loadingFallback ?? null;
}
