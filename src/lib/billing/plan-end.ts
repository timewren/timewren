/**
 * Hvilken servicemail skal en opsagt kunde have (#1298)? Én ca. syv dage før
 * perioden slutter og én, når den er slut. Rene regler uden database.
 */

const DAY_MS = 86_400_000;

/** Første dag, mailen før periodens slutning sendes. */
export const PLAN_ENDING_DAYS = 7;
/** Senest så mange dage før slutningen, hvis en kørsel fejlede. */
const PLAN_ENDING_MIN_DAYS = 3;
/**
 * Bekræftelsen på opsigelsen har allerede datoen. Er den nyere end det her,
 * er mailen før slutningen kun en gentagelse.
 */
const CONFIRMATION_FRESH_DAYS = 7;
/** Så længe efter slutningen må "er slut" sendes, hvis en kørsel fejlede. */
export const PLAN_ENDED_WINDOW_DAYS = 7;

export type PlanEndKind = "ending" | "ended";

export interface PlanEndSubscription {
  status: string;
  cancelAtPeriodEnd: boolean | null;
  canceledAt: Date | null;
  cancellationReasonAt: Date | null;
  trialEndsAt: Date | null;
}

export interface PlanEnd {
  endsAt: Date;
  /** Udbyderen har afsluttet abonnementet. */
  ended: boolean;
}

/** Dagen, kunden sagde op. */
export function cancelledOn(
  sub: Pick<PlanEndSubscription, "canceledAt" | "cancellationReasonAt">,
): Date | null {
  const { canceledAt, cancellationReasonAt } = sub;
  if (!canceledAt) return null;
  return cancellationReasonAt && cancellationReasonAt < canceledAt
    ? cancellationReasonAt
    : canceledAt;
}

/** Abonnementet fortsætter: aktivt og ikke opsagt. */
export function isContinuing(
  sub: Pick<PlanEndSubscription, "status" | "cancelAtPeriodEnd">,
): boolean {
  return (
    ["active", "trialing", "past_due"].includes(sub.status) &&
    !sub.cancelAtPeriodEnd
  );
}

/** Mailen, der er tid til nu, eller null. */
export function duePlanEndNotice(
  sub: PlanEndSubscription,
  { endsAt, ended }: PlanEnd,
  now: Date,
): PlanEndKind | null {
  const cancelled = cancelledOn(sub);
  // En slutdato før opsigelsen er forældet eller en manglende betaling
  if (!cancelled || endsAt < cancelled) return null;
  // Opsagt i prøven: prøvens egne mails fortæller, at den er slut
  if (sub.trialEndsAt && endsAt.getTime() <= sub.trialEndsAt.getTime() + DAY_MS)
    return null;

  const daysLeft = (endsAt.getTime() - now.getTime()) / DAY_MS;
  // "Du har adgang som nu" skal passe, så rækken skal stadig være aktiv
  if (sub.status === "active" && sub.cancelAtPeriodEnd && !ended) {
    const sinceCancelled = (now.getTime() - cancelled.getTime()) / DAY_MS;
    return daysLeft <= PLAN_ENDING_DAYS &&
      daysLeft > PLAN_ENDING_MIN_DAYS &&
      sinceCancelled >= CONFIRMATION_FRESH_DAYS
      ? "ending"
      : null;
  }
  // "Kontoen står nu på Gratis": opsagte rækker er på Gratis (isFreeSubscription)
  if ((sub.status === "canceled" || sub.status === "free") && ended) {
    return daysLeft <= 0 && daysLeft > -PLAN_ENDED_WINDOW_DAYS ? "ended" : null;
  }
  return null;
}
