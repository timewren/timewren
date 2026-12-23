"use client";

import { CreditCard, ExternalLink } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { toIntlLocale } from "@/i18n/format-locale";
import {
  clearPortal,
  PORTAL_RETURN_PARAM,
  PORTAL_RETURN_VALUE,
  portalReturnChanges,
  readPortal,
  rememberCheckout,
  rememberPortal,
} from "@/lib/billing/timewren-funnel";
import type { RouterOutputs } from "@/lib/trpc/routers";
import { trackCloudFunnel } from "@/lib/umami-events";
import { trpc } from "@/providers/trpc-provider";
import { PauseOffer } from "./PauseOffer";

/** Er siden kundeportalens retur (return_url med ?portal=return)? */
function isPortalReturn(): boolean {
  if (typeof window === "undefined") return false;
  return (
    new URLSearchParams(window.location.search).get(PORTAL_RETURN_PARAM) ===
    PORTAL_RETURN_VALUE
  );
}

/** Hele dage til prøvens slutning, rundet op (som subscription.getDetails). */
export function daysUntil(end: Date | string, now = Date.now()): number {
  return Math.max(0, Math.ceil((new Date(end).getTime() - now) / 86_400_000));
}

/** Det, tragt-målingen sammenligner før og efter kundeportalen. */
function snapshotOf(
  current: {
    tier: string;
    billingCycle?: string | null;
    cancelAtPeriodEnd?: boolean | null;
    hasLiveSubscription: boolean;
  },
  org: string | null,
) {
  return {
    org,
    plan: current.tier,
    interval:
      current.billingCycle === "yearly"
        ? ("year" as const)
        : ("month" as const),
    cancelAtPeriodEnd: !!current.cancelAtPeriodEnd,
    live: current.hasLiveSubscription,
  };
}

type Overview = Extract<
  RouterOutputs["timewrenBilling"]["overview"],
  { enabled: true }
>;
type Plan = Overview["plans"][number];
type PaidTier = "privat" | "solo" | "team" | "business";

/**
 * Abonnement på TimeWren Cloud: planer i EUR ekskl. moms, Stripe Checkout og
 * kundeportalen (lib/trpc/routers/timewrenBilling.ts). Bruges på
 * abonnementssiden og i den udskudte plandialog. TimeTracks side er uændret.
 */
export function TimewrenBillingPanel({
  preferredTier,
  initialInterval,
  afterCheckoutCreated,
  onContinueFree,
  organizationId,
}: {
  /** Planen fra signup-linket (?plan=); fremhæves i listen. */
  preferredTier?: string;
  /** Intervallet fra signup-linket (?interval=year); ellers måned. */
  initialInterval?: "month" | "year";
  /**
   * Siden gælder netop denne organisation (et `?org=`-link fra en mail).
   * Viser opslaget en anden, vises intet abonnement eller nogen knap.
   */
  organizationId?: string;
  /** Luk plandialogen efter oprettet checkout. Fejl må ikke blokere Stripe. */
  afterCheckoutCreated?: () => Promise<unknown>;
  /** Vises som knap i plandialogen: fortsæt på Gratis. */
  onContinueFree?: () => void;
}) {
  const t = useTranslations("settingsSubscription.timewren");
  const tOrgLink = useTranslations("settingsSubscription.orgLink");
  const locale = useLocale();
  const { data, isLoading, isError, refetch, isFetching } =
    trpc.timewrenBilling.overview.useQuery();
  const [pending, setPending] = useState<string | null>(null);
  const [seatDraft, setSeatDraft] = useState<Record<string, number>>({});
  const [interval, setBillingInterval] = useState<"month" | "year">(
    initialInterval ?? "month",
  );

  const checkout = trpc.timewrenBilling.checkout.useMutation();
  const portal = trpc.timewrenBilling.portal.useMutation();

  // Retur fra kundeportalen: plan_changed eller subscription_cancelled, når
  // abonnementet har ændret sig siden portalen blev åbnet, for samme
  // organisation og kun på portalens retur. Webhooken kan halte efter
  // kunden, så abonnementet hentes igen et par gange.
  const currentSnapshot =
    data?.enabled === true
      ? snapshotOf(data.current, data.organizationId)
      : null;
  const snapshotKey = currentSnapshot ? JSON.stringify(currentSnapshot) : "";
  useEffect(() => {
    if (!snapshotKey) return;
    const changes = portalReturnChanges(readPortal(), JSON.parse(snapshotKey), {
      returned: isPortalReturn(),
    });
    if (changes.length === 0) return;
    clearPortal();
    for (const { event, plan, interval } of changes) {
      trackCloudFunnel(event, { plan, interval });
    }
  }, [snapshotKey]);
  useEffect(() => {
    if (!readPortal() || !isPortalReturn()) return;
    const timers = [4000, 12000].map((ms) =>
      setTimeout(() => void refetch(), ms),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [refetch]);

  // Fejler opslaget, må hverken betalingen eller "Fortsæt på Gratis" i
  // plandialogen forsvinde uden forklaring.
  if (isError && !data) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900 p-6"
      >
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {t("loadFailed")}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-tt-gran px-4 py-2.5 text-sm font-medium text-tt-paa-gran transition-colors hover:bg-tt-gran-moerk disabled:opacity-60"
          >
            {t("retry")}
          </button>
          {onContinueFree && (
            <button
              type="button"
              onClick={onContinueFree}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 dark:border-gray-700 px-4 py-2.5 text-sm font-medium text-gray-800 dark:text-gray-200 transition-colors hover:bg-gray-50 dark:hover:bg-gray-800"
            >
              {t("stayFree")}
            </button>
          )}
        </div>
      </div>
    );
  }
  if (isLoading || !data || !data.enabled) return null;
  if (organizationId !== undefined && data.organizationId !== organizationId) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100"
      >
        <p className="font-medium">{tOrgLink("blockedTitle")}</p>
        <p className="mt-1 text-sm">{tOrgLink("blocked")}</p>
      </div>
    );
  }
  // Checkout og portal gælder den organisation, opslaget viste; er sessionen
  // skiftet siden (fx i en anden fane), afviser serveren handlingen.
  const boundOrganizationId = organizationId ?? data.organizationId;

  const eur = (amount: number) =>
    new Intl.NumberFormat(toIntlLocale(locale), {
      style: "currency",
      currency: "EUR",
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  const day = (d: Date | string) =>
    new Intl.DateTimeFormat(toIntlLocale(locale), {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(d));

  const { current } = data;
  // Årsbetaling kun når serveren har årspriserne (ellers som før: måned).
  const yearly = data.yearlyAvailable && interval === "year";
  const planName = (tier: string) => t(`plans.${tier}` as "plans.free");

  const seatsFor = (plan: Plan) =>
    seatDraft[plan.tier] ??
    Math.min(plan.maxUsers, Math.max(plan.minUsers, data.seatsInUse));

  const startCheckout = async (plan: Plan) => {
    setPending(plan.tier);
    try {
      const result = await checkout.mutateAsync({
        tier: plan.tier as PaidTier,
        seats: plan.perUser ? seatsFor(plan) : undefined,
        ...(yearly ? { interval: "year" as const } : {}),
        organizationId: boundOrganizationId,
      });
      await afterCheckoutCreated?.().catch((error) =>
        console.error("TimeWren checkout: afterCheckoutCreated failed", error),
      );
      // Tragten: checkout_started nu, checkout_completed på success-returen.
      const funnel = {
        plan: plan.tier,
        interval: yearly ? ("year" as const) : ("month" as const),
      };
      rememberCheckout(funnel);
      trackCloudFunnel("checkout_started", funnel);
      window.location.href = result.url;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setPending(null);
    }
  };

  const openPortal = async () => {
    setPending("portal");
    try {
      const result = await portal.mutateAsync({
        organizationId: boundOrganizationId,
      });
      rememberPortal(snapshotOf(current, boundOrganizationId));
      window.location.href = result.url;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setPending(null);
    }
  };

  const users = (p: Plan) =>
    p.perUser
      ? t("users.range", { min: p.minUsers, max: p.maxUsers })
      : p.maxUsers === 1
        ? t("users.one")
        : t("users.upTo", { n: p.maxUsers });
  const clients = (p: Plan) =>
    p.maxActiveClients === null
      ? t("clients.unlimited")
      : t("clients.upTo", { n: p.maxActiveClients });

  const card =
    "rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900";
  const primary =
    "inline-flex items-center justify-center gap-2 rounded-lg bg-tt-gran px-4 py-2.5 text-sm font-medium text-tt-paa-gran transition-colors hover:bg-tt-gran-moerk disabled:opacity-60";
  const secondary =
    "inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 dark:border-gray-700 px-4 py-2.5 text-sm font-medium text-gray-800 dark:text-gray-200 transition-colors hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-60";

  return (
    <div className="space-y-4">
      {!onContinueFree && (
        <section className={`${card} p-6`} aria-labelledby="tw-current">
          <h2
            id="tw-current"
            className="text-sm font-medium text-gray-500 dark:text-gray-400"
          >
            {t("currentTitle")}
          </h2>
          <p className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
            {t("currentPlan", { plan: planName(current.tier) })}
            {!current.isFree && current.seatCount > 1 && (
              <span className="ml-2 text-base font-normal text-gray-600 dark:text-gray-400">
                {t("seatCount", { count: current.seatCount })}
              </span>
            )}
          </p>
          <div className="mt-2 space-y-1 text-sm text-gray-600 dark:text-gray-400">
            {current.isFree && <p>{t("freeNote")}</p>}
            {current.status === "past_due" && (
              <p className="font-medium text-red-700 dark:text-red-400">
                {t("pastDue")}
              </p>
            )}
            {current.trialEndsAt && (
              <p>
                {t("trialEnds", { date: day(current.trialEndsAt) })}{" "}
                <span className="font-medium text-gray-900 dark:text-white">
                  {t("trialDaysLeft", {
                    count: daysUntil(current.trialEndsAt),
                  })}
                </span>
              </p>
            )}
            {current.billingCycle === "yearly" && <p>{t("billedYearly")}</p>}
            {!current.isFree &&
              current.currentPeriodEnd &&
              !current.trialEndsAt && (
                <p>
                  {current.cancelAtPeriodEnd
                    ? t("endsOn", { date: day(current.currentPeriodEnd) })
                    : t("renews", { date: day(current.currentPeriodEnd) })}
                </p>
              )}
          </div>
          {current.canOpenPortal && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={openPortal}
                disabled={pending !== null}
                className={current.hasLiveSubscription ? primary : secondary}
              >
                <ExternalLink className="h-4 w-4" aria-hidden />
                {t("manage")}
              </button>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t("manageHint")}
              </p>
            </div>
          )}
          {current.hasLiveSubscription &&
            current.status === "active" &&
            !current.cancelAtPeriodEnd && (
              <div className="mt-4">
                <PauseOffer organizationId={boundOrganizationId} />
              </div>
            )}
        </section>
      )}

      {!current.hasLiveSubscription && (
        <section className={`${card} p-6`} aria-labelledby="tw-plans">
          <h2
            id="tw-plans"
            className="text-lg font-semibold text-gray-900 dark:text-white"
          >
            {t("chooseTitle")}
          </h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {data.yearlyAvailable ? t("chooseLeadYearly") : t("chooseLead")}
          </p>
          {data.yearlyAvailable && (
            <fieldset className="mt-4">
              <legend className="sr-only">{t("intervalLabel")}</legend>
              <div className="inline-flex rounded-lg border border-gray-300 dark:border-gray-700 p-1">
                {(["month", "year"] as const).map((value) => (
                  <label
                    key={value}
                    className={`cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-tt-gran ${
                      interval === value
                        ? "bg-tt-gran text-tt-paa-gran"
                        : "text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                    }`}
                  >
                    <input
                      type="radio"
                      name="tw-interval"
                      value={value}
                      checked={interval === value}
                      onChange={() => setBillingInterval(value)}
                      className="sr-only"
                    />
                    {value === "month" ? t("intervalMonth") : t("intervalYear")}
                    {value === "year" && (
                      <span className="ml-1.5 font-normal opacity-80">
                        {t("yearlySaving", {
                          months: 12 - data.yearlyMonths,
                        })}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {data.plans
              .filter((p) => p.tier !== "free")
              .map((plan) => {
                const withTrial = data.trialEligible && plan.tier !== "privat";
                const seats = seatsFor(plan);
                return (
                  <li
                    key={plan.tier}
                    data-preferred={
                      plan.tier === preferredTier ? "true" : undefined
                    }
                    className={`flex flex-col rounded-lg border p-4 ${
                      plan.tier === preferredTier
                        ? "border-tt-gran ring-1 ring-tt-gran"
                        : "border-gray-200 dark:border-gray-800"
                    }`}
                  >
                    <h3 className="font-medium text-gray-900 dark:text-white">
                      {planName(plan.tier)}
                    </h3>
                    <p className="mt-1">
                      <span className="text-2xl font-semibold tabular-nums text-gray-900 dark:text-white">
                        {eur(yearly ? plan.yearlyPriceEur : plan.priceEur)}
                      </span>{" "}
                      <span className="text-sm text-gray-600 dark:text-gray-400">
                        {yearly
                          ? plan.perUser
                            ? t("perUserYear")
                            : t("perYear")
                          : plan.perUser
                            ? t("perUserMonth")
                            : t("perMonth")}
                        , {t("exclVat")}
                      </span>
                    </p>
                    <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                      {users(plan)}. {clients(plan)}.
                    </p>
                    {plan.perUser && (
                      <label className="mt-3 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                        {t("seatsLabel")}
                        <input
                          type="number"
                          inputMode="numeric"
                          min={plan.minUsers}
                          max={plan.maxUsers}
                          value={seats}
                          onChange={(e) => {
                            const n = Number.parseInt(e.target.value, 10);
                            if (Number.isFinite(n)) {
                              setSeatDraft((s) => ({ ...s, [plan.tier]: n }));
                            }
                          }}
                          onBlur={() =>
                            setSeatDraft((s) => ({
                              ...s,
                              [plan.tier]: Math.min(
                                plan.maxUsers,
                                Math.max(plan.minUsers, seats),
                              ),
                            }))
                          }
                          className="w-20 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-950 px-2 py-1 tabular-nums"
                        />
                      </label>
                    )}
                    <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                      {withTrial
                        ? t("trial", { days: data.trialDays })
                        : t("noTrial")}
                    </p>
                    <button
                      type="button"
                      onClick={() => startCheckout(plan)}
                      disabled={pending !== null}
                      className={`${primary} mt-3`}
                    >
                      <CreditCard className="h-4 w-4" aria-hidden />
                      {t("choose", { plan: planName(plan.tier) })}
                    </button>
                  </li>
                );
              })}
          </ul>
          <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
            {t("securePayment")}
          </p>
          {onContinueFree && (
            <div className="mt-4">
              <button
                type="button"
                onClick={onContinueFree}
                disabled={pending !== null}
                className={secondary}
              >
                {t("stayFree")}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
