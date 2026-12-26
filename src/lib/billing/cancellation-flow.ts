import { z } from "zod";
import {
  CANCELLATION_FEEDBACK_MAX,
  CANCELLATION_REASONS,
  type CancellationReason,
  normalizeCancellationFeedback,
  PAUSE_MONTHS,
  PAUSE_REQUEST_DEDUPE_MS,
  type PauseMonths,
} from "./cancellation";

/**
 * Opsigelse med årsag og pause-anmodning i TimeTracks Alunta-flow (#1292).
 * Rene funktioner og injicerede afhængigheder, så routeren er tynd og reglerne
 * kan testes uden database og mail.
 */

/**
 * Input til `subscription.cancel`. Valgfrit, så ældre klienter (apps, der
 * kalder uden input) stadig kan opsige; fritekst over loftet afkortes.
 */
export const cancelInputSchema = z
  .object({
    organizationId: z.string().min(1).max(100).nullable(),
    reason: z.enum(CANCELLATION_REASONS),
    feedback: z
      .string()
      .max(CANCELLATION_FEEDBACK_MAX * 4)
      .optional(),
  })
  .optional();

export type CancelInput = z.infer<typeof cancelInputSchema>;

/** Kun de ekstra pladser, aldrig planen (#1683). */
export const seatsInputSchema = z.object({
  organizationId: z.string().min(1).max(100).nullable(),
});

/** Valgfrit for ældre klienter: uden input genaktiveres kun planen. */
export const reactivateInputSchema = seatsInputSchema
  .extend({
    /** Siden har vist kunden, at pladserne følger med. */
    includeSeats: z.boolean(),
  })
  .optional();

export const pauseInputSchema = z.object({
  organizationId: z.string().min(1).max(100).nullable(),
  months: z
    .number()
    .int()
    .refine((m): m is PauseMonths =>
      (PAUSE_MONTHS as readonly number[]).includes(m),
    ),
});

/**
 * Kolonnerne for årsagen ved en opsigelse. Tidspunktet sættes altid, også
 * uden input (ældre klienter), så admin-digesten tæller opsigelsen (som
 * "other").
 */
export function cancellationReasonFields(
  input: CancelInput,
  now: Date,
): {
  cancellationReason: CancellationReason | null;
  cancellationFeedback: string | null;
  cancellationReasonAt: Date;
} {
  if (!input) {
    return {
      cancellationReason: null,
      cancellationFeedback: null,
      cancellationReasonAt: now,
    };
  }
  return {
    cancellationReason: input.reason,
    cancellationFeedback: normalizeCancellationFeedback(input.feedback),
    cancellationReasonAt: now,
  };
}

export interface PauseSubscriptionState {
  status: string | null;
  cancelAtPeriodEnd: boolean | null;
  aluntaSubscriptionId: string | null;
  stripeSubscriptionId: string | null;
  storeProvider?: string | null;
}

/**
 * Pause tilbydes kun et betalt, aktivt abonnement, der ikke allerede er
 * opsagt og ikke faktureres af en app-butik (Mads sætter pausen manuelt hos
 * Alunta eller Stripe). Udbyderen følger brandet: på TimeTrack er et
 * Stripe-id historisk (fra før Alunta), så kun Alunta-id'et tæller dér.
 */
export function canRequestPause(
  sub: PauseSubscriptionState | null | undefined,
  opts: { stripe: boolean },
): boolean {
  return (
    !!sub &&
    sub.status === "active" &&
    !sub.cancelAtPeriodEnd &&
    !sub.storeProvider &&
    !!(opts.stripe ? sub.stripeSubscriptionId : sub.aluntaSubscriptionId)
  );
}

export interface PauseRequestDeps {
  now: Date;
  /**
   * Sætter flaget, hvis der ikke er en anmodning siden `since`. false = der
   * er allerede en (dobbeltklik, eller anmodet for nylig).
   */
  claim(args: {
    months: PauseMonths;
    now: Date;
    since: Date;
  }): Promise<boolean>;
  /** Fjerner flaget igen, når mailen til administratoren ikke kom af sted. */
  release(now: Date): Promise<void>;
  notifyAdmin(months: PauseMonths): Promise<void>;
  notifyCustomer(months: PauseMonths): Promise<void>;
  logError(message: string): void;
}

/**
 * Anmodning om pause: flaget sættes først (det er posten), så får
 * administratoren mail. Fejler den, fjernes flaget og fejlen kastes, så
 * kunden kan prøve igen. Kundens kvittering er bedst-muligt.
 */
export async function requestSubscriptionPause(
  months: PauseMonths,
  deps: PauseRequestDeps,
): Promise<{ alreadyRequested: boolean }> {
  const since = new Date(deps.now.getTime() - PAUSE_REQUEST_DEDUPE_MS);
  const claimed = await deps.claim({ months, now: deps.now, since });
  if (!claimed) return { alreadyRequested: true };

  try {
    await deps.notifyAdmin(months);
  } catch (err) {
    await deps.release(deps.now);
    throw err;
  }

  try {
    await deps.notifyCustomer(months);
  } catch {
    deps.logError("Pause request receipt mail failed");
  }
  return { alreadyRequested: false };
}
