/**
 * Cloud-tragten i browseren (docs/telemetry.md, "Cloud-tragten"): hvad der
 * skal huskes mellem appen og Stripe-siderne, så checkout_completed,
 * plan_changed og subscription_cancelled kan måles på returen uden webhook
 * og uden persondata. Kun plan, interval og to flag gemmes, i sessionStorage.
 */

import { trackCloudFunnel } from "@/lib/umami-events";

const CHECKOUT_KEY = "timewren.funnel.checkout";
const PORTAL_KEY = "timewren.funnel.portal";
/** En portalsession, der ikke er kommet retur inden da, tælles ikke. */
const PORTAL_MAX_AGE_MS = 30 * 60_000;

export interface FunnelPlan {
  plan: string;
  interval: "month" | "year";
}

export interface PortalSnapshot extends FunnelPlan {
  cancelAtPeriodEnd: boolean;
  live: boolean;
  /**
   * Organisationen, portalen blev åbnet for. Bliver i sessionStorage og
   * sendes aldrig til Umami; kun til at sammenligne med samme organisation.
   */
  org: string | null;
  at: number;
}

/** Query-parameteren på kundeportalens return_url (createTimewrenPortal). */
export const PORTAL_RETURN_PARAM = "portal";
export const PORTAL_RETURN_VALUE = "return";

function read<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Lagring kan være blokeret; målingen er valgfri. */
  }
}

export function rememberCheckout(plan: FunnelPlan) {
  write(CHECKOUT_KEY, plan);
}

/**
 * TimeTrack (Alunta): checkoutet er oprettet, og kunden sendes videre. Uden
 * valgt plan, eller fra Gratis, vælger serveren Selvstændig.
 */
export function checkoutStarted(
  tier: string | null | undefined,
  billingCycle: string | null | undefined,
) {
  const funnel: FunnelPlan = {
    plan: tier && tier !== "free" ? tier : "solo",
    interval: billingCycle === "yearly" ? "year" : "month",
  };
  rememberCheckout(funnel);
  trackCloudFunnel("checkout_started", funnel);
}

/** Planen fra det checkout, kunden kom retur fra; læses kun én gang. */
export function takeCheckout(): FunnelPlan | null {
  const plan = read<FunnelPlan>(CHECKOUT_KEY);
  write(CHECKOUT_KEY, null);
  return plan;
}

export function rememberPortal(snapshot: Omit<PortalSnapshot, "at">) {
  write(PORTAL_KEY, { ...snapshot, at: Date.now() });
}

export function readPortal(now = Date.now()): PortalSnapshot | null {
  const snap = read<PortalSnapshot>(PORTAL_KEY);
  if (!snap) return null;
  if (now - snap.at > PORTAL_MAX_AGE_MS) {
    write(PORTAL_KEY, null);
    return null;
  }
  return snap;
}

export function clearPortal() {
  write(PORTAL_KEY, null);
}

const TRIAL_SEEN_KEY = "timewren.funnel.trial-seen";

/**
 * trial_ending_seen: kunden har set prøvebanneret med N dage tilbage. Én gang
 * pr. antal resterende dage pr. browser, så en daglig bruger tæller én gang
 * om dagen, ikke ved hver sidevisning.
 */
export function markTrialEndingSeen(
  daysLeft: number,
  plan: string | null,
  track: (
    name: "trial_ending_seen",
    data: { plan?: string | null; days_left?: number },
  ) => void = (name, data) => trackCloudFunnel(name, data),
): boolean {
  const key = `${plan ?? "?"}:${daysLeft}`;
  try {
    if (localStorage.getItem(TRIAL_SEEN_KEY) === key) return false;
    localStorage.setItem(TRIAL_SEEN_KEY, key);
  } catch {
    return false;
  }
  track("trial_ending_seen", { plan, days_left: daysLeft });
  return true;
}

export type PortalChange =
  | { event: "plan_changed"; plan: string; interval: "month" | "year" }
  | {
      event: "subscription_cancelled";
      plan: string;
      interval: "month" | "year";
    };

/**
 * Ændringerne efter en portalretur, afgrænset lokalt: kun når siden faktisk
 * er portalens retur (`?portal=return`), og kun for den organisation,
 * portalen blev åbnet for. Ellers ville en uændret retur fra én organisation
 * og et besøg på en anden organisations Gratis-side tælle som en opsigelse.
 */
export function portalReturnChanges(
  before: PortalSnapshot | null,
  after: Omit<PortalSnapshot, "at">,
  { returned }: { returned: boolean },
): PortalChange[] {
  if (!before || !returned || before.org !== after.org) return [];
  return portalChanges(before, after);
}

/**
 * Hvad der er sket i portalen, ud fra abonnementet før og efter. Opsigelse
 * (planlagt eller straks) vinder over et samtidigt planskift.
 */
export function portalChanges(
  before: Omit<PortalSnapshot, "at" | "org">,
  after: Omit<PortalSnapshot, "at" | "org">,
): PortalChange[] {
  const cancelled =
    (before.live && !after.live) ||
    (!before.cancelAtPeriodEnd && after.cancelAtPeriodEnd);
  if (cancelled) {
    return [
      {
        event: "subscription_cancelled",
        plan: before.plan,
        interval: before.interval,
      },
    ];
  }
  if (
    after.live &&
    (before.plan !== after.plan || before.interval !== after.interval)
  ) {
    return [
      { event: "plan_changed", plan: after.plan, interval: after.interval },
    ];
  }
  return [];
}
