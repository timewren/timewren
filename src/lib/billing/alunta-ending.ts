import { AluntaApiError, type AluntaSubscription, alunta } from "@/lib/alunta";

/**
 * En opsigelse hos Alunta lukker ikke adgangen: abonnementet står som
 * `under_cancellation` og løber til og med `end_date`. Alunta sender
 * `subscription.cancelled` ved opsigelsen og `subscription.ended`, når det
 * faktisk slutter. Betalt adgang må først fjernes dér.
 */
interface EndingSubscription {
  status?: string | null;
  end_date?: string | null;
}

/** `end_date`, når den er gyldig og ikke er passeret; ellers null. */
export function futureEndDate(
  sub: EndingSubscription | null | undefined,
  now: Date = new Date(),
): Date | null {
  if (!sub?.end_date) return null;
  const end = new Date(sub.end_date);
  return end.getTime() > now.getTime() ? end : null;
}

export function isUnderCancellation(
  sub: EndingSubscription | null | undefined,
): boolean {
  return (sub?.status ?? "").toLowerCase() === "under_cancellation";
}

/** Opsagt, men kunden har stadig adgang frem til den returnerede dag. */
export function runsUntil(
  sub: EndingSubscription | null | undefined,
  now: Date = new Date(),
): Date | null {
  return isUnderCancellation(sub) ? futureEndDate(sub, now) : null;
}

/** Løber uden slutdato: der er ingen opsigelse hos Alunta. */
export function runsWithoutEnd(
  sub: EndingSubscription | null | undefined,
): boolean {
  return (
    (sub?.status ?? "").toLowerCase() === "active" && sub?.end_date === null
  );
}

/** Sluttet hos Alunta, også når kun datoen er passeret. */
export function hasEnded(
  sub: EndingSubscription,
  now: Date = new Date(),
): boolean {
  const status = (sub.status ?? "").toLowerCase();
  if (["cancelled", "canceled", "expired"].includes(status)) {
    return futureEndDate(sub, now) === null;
  }
  return isUnderCancellation(sub) && !!sub.end_date && !futureEndDate(sub, now);
}

/**
 * Stop fornyelsen hos Alunta. Abonnementet løber til udgangen af det, der er
 * betalt. Alunta svarer 422, hvis det allerede er opsagt; så er der intet at
 * følge op på. Returnerer abonnementet, som det er bagefter. `onStopped` kaldes
 * kun, når netop dette kald opsagde det.
 */
export async function cancelUnlessEnding(
  uuid: string,
  onStopped?: (sub: AluntaSubscription) => Promise<void>,
): Promise<AluntaSubscription> {
  try {
    const { data } = await alunta.subscriptions.cancel(uuid);
    await onStopped?.(data);
    return data;
  } catch (err) {
    if (!(err instanceof AluntaApiError) || err.status !== 422) throw err;
    const { data } = await alunta.subscriptions.get(uuid);
    if (!isUnderCancellation(data) && !hasEnded(data)) throw err;
    return data;
  }
}
