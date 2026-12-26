import type Stripe from "stripe";

/**
 * Opsigelsesårsager (#1292), fælles for begge brands. Værdierne er de samme
 * som Stripes `cancellation_details.feedback`, så TimeWren-portalens svar kan
 * gemmes uden oversættelse, og TimeTracks Alunta-flow bruger samme liste.
 */
export const CANCELLATION_REASONS = [
  "too_expensive",
  "unused",
  "missing_features",
  "switched_service",
  "too_complex",
  "low_quality",
  "customer_service",
  "other",
] as const;

export type CancellationReason = (typeof CANCELLATION_REASONS)[number];

/** Valgene i Alunta-dialogen og i Stripe-portalen, i visningsrækkefølge. */
export const OFFERED_CANCELLATION_REASONS = [
  "too_expensive",
  "unused",
  "missing_features",
  "switched_service",
  "too_complex",
  "other",
] as const satisfies readonly CancellationReason[];

/** Øvre grænse for fritekst (tegn). Længere tekst afkortes. */
export const CANCELLATION_FEEDBACK_MAX = 1000;

/** Pausens mulige længde i måneder. */
export const PAUSE_MONTHS = [1, 2] as const;
export type PauseMonths = (typeof PAUSE_MONTHS)[number];

/** En ny pause-anmodning inden for dette vindue sender ingen nye mails. */
export const PAUSE_REQUEST_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

export function isCancellationReason(v: unknown): v is CancellationReason {
  return (
    typeof v === "string" &&
    (CANCELLATION_REASONS as readonly string[]).includes(v)
  );
}

/** Trimmer fritekst; tom tekst bliver null, lang tekst afkortes. */
export function normalizeCancellationFeedback(
  v: string | null | undefined,
): string | null {
  const trimmed = (v ?? "").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, CANCELLATION_FEEDBACK_MAX);
}

export interface CancellationState {
  cancellationReason: string | null;
  cancellationFeedback: string | null;
  cancellationReasonAt: Date | null;
}

/** Nulstiller årsagen, når abonnementet genaktiveres (#1292). */
export const CLEARED_CANCELLATION_FIELDS = {
  cancellationReason: null,
  cancellationFeedback: null,
  cancellationReasonAt: null,
} as const;

/**
 * Nulstiller hele opsigelsen, når et nyt eller genoptaget base-abonnement
 * aktiveres på rækken. Ellers bliver det gamle flag stående, og en betalende
 * kunde ligner én, der har opsagt (#1298).
 */
export const CLEARED_CANCELLATION = {
  cancelAtPeriodEnd: false,
  canceledAt: null,
  ...CLEARED_CANCELLATION_FIELDS,
} as const;

/**
 * Årsagsfelterne fra et Stripe-abonnement (`cancellation_details`).
 * `cancellationReasonAt` er tidspunktet for opsigelsen (Stripes
 * `canceled_at`, som også sættes ved opsigelse til periodens slutning), og det
 * er det, admin-digesten tæller ugens opsigelser efter. Derfor gemmes en
 * opsigelse også uden årsag (Stripe Dashboard/API). Tomt objekt = rør ikke
 * kolonnerne (uændret, eller ikke opsagt og intet gemt). Genaktivering
 * nulstiller felterne, så en senere opsigelse med samme årsag tælles igen.
 * `reason` er Stripes egen kategori (fx `cancellation_requested`) og gemmes
 * ikke; det er `feedback` (kundens valg) og `comment` (fritekst), der tæller.
 */
export function cancellationFieldsFromStripe(
  sub: Pick<
    Stripe.Subscription,
    | "cancellation_details"
    | "cancel_at_period_end"
    | "cancel_at"
    | "canceled_at"
    | "status"
  >,
  existing: CancellationState | null,
  now: Date,
): Partial<{
  cancellationReason: CancellationReason | null;
  cancellationFeedback: string | null;
  cancellationReasonAt: Date | null;
}> {
  const canceling =
    !!sub.cancel_at_period_end || !!sub.cancel_at || sub.status === "canceled";
  if (!canceling) {
    const stored =
      !!existing &&
      (existing.cancellationReasonAt !== null ||
        existing.cancellationReason !== null ||
        existing.cancellationFeedback !== null);
    return stored ? { ...CLEARED_CANCELLATION_FIELDS } : {};
  }
  const details = sub.cancellation_details;
  const reason = isCancellationReason(details?.feedback)
    ? details.feedback
    : null;
  const feedback = normalizeCancellationFeedback(details?.comment);
  const at = sub.canceled_at
    ? new Date(sub.canceled_at * 1000)
    : (existing?.cancellationReasonAt ?? now);
  if (
    existing &&
    existing.cancellationReason === reason &&
    existing.cancellationFeedback === feedback &&
    existing.cancellationReasonAt?.getTime() === at.getTime()
  ) {
    return {};
  }
  return {
    cancellationReason: reason,
    cancellationFeedback: feedback,
    cancellationReasonAt: at,
  };
}

export interface CancellationDigestRow {
  reason: string | null;
  feedback: string | null;
  label: string;
}

export interface CancellationSummary {
  /**
   * Antal pr. årsag, flest først; ukendt/ingen årsag (ældre klienter, Stripe
   * Dashboard) tæller som "other".
   */
  counts: { reason: CancellationReason; count: number }[];
  /** Fritekster med kontoens label (mail eller navn), nyeste først. */
  comments: { label: string; text: string }[];
}

/** Samler ugens opsigelser til admin-digesten. */
export function summarizeCancellations(
  rows: CancellationDigestRow[],
): CancellationSummary {
  const counts = new Map<CancellationReason, number>();
  const comments: { label: string; text: string }[] = [];
  for (const row of rows) {
    const reason = isCancellationReason(row.reason) ? row.reason : "other";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
    const text = normalizeCancellationFeedback(row.feedback);
    if (text) comments.push({ label: row.label, text });
  }
  return {
    counts: [...counts.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort(
        (a, b) =>
          b.count - a.count ||
          CANCELLATION_REASONS.indexOf(a.reason) -
            CANCELLATION_REASONS.indexOf(b.reason),
      ),
    comments,
  };
}
