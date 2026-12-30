import { render } from "@react-email/render";
import { createElement } from "react";
import {
  CancellationConfirmedEmail,
  type UnpaidCancellation,
} from "@/components/email/CancellationConfirmedEmail";
import { FirstPaymentEmail } from "@/components/email/FirstPaymentEmail";
import { PauseRequestedEmail } from "@/components/email/PauseRequestedEmail";
import { PaymentFailedEmail } from "@/components/email/PaymentFailedEmail";
import { PaymentInvoiceEmail } from "@/components/email/PaymentInvoiceEmail";
import { PaymentReminderEmail } from "@/components/email/PaymentReminderEmail";
import { PlanEndEmail } from "@/components/email/PlanEndEmail";
import {
  TrialEndingEmail,
  trialWhen,
} from "@/components/email/TrialEndingEmail";
import { TrialExpiredEmail } from "@/components/email/TrialExpiredEmail";
import { toIntlLocale } from "@/i18n/format-locale";
import type { FirstPayment } from "@/lib/billing/first-payment";
import type { PaidSeats } from "@/lib/billing/paid-seats-on-free";
import {
  formatOutstanding,
  type LinkInvoice,
} from "@/lib/billing/payment-link-invoice";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
} from "@/lib/billing/plan-caps";
import type { PlanEndKind } from "@/lib/billing/plan-end";
import { brand as buildBrand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import { brandUrl, resolveMailBrand } from "@/lib/email/mail-brand";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { renderEmail } from "@/lib/email/render-email";
import { isTestEmailRecipientOrAllow } from "@/lib/email/test-recipient";
import { getMailTransport, isMailAvailable } from "@/lib/email/transport";
import { DEFAULT_FROM_EMAIL, resend } from "@/lib/resend";
import {
  copenhagenDayStart,
  copenhagenDaysBetween,
} from "@/lib/time/copenhagen";
import { deliveryError } from "./delivery-rejection";
import {
  logEmailSkipped,
  wasEmailSentRecently,
  withEmailLogging,
} from "./logger";

// ─── Payment Failed ─────────────────────────────────────────────────

interface SendPaymentFailedEmailParams {
  to: string;
  userName: string;
  amountDue: string;
  billingPortalUrl: string;
  userId?: string;
}

export async function sendPaymentFailedEmail({
  to,
  userName,
  amountDue,
  billingPortalUrl,
  userId,
}: SendPaymentFailedEmailParams) {
  const mb = await resolveMailBrand({ userId, email: to });
  const logContext = {
    emailType: "payment_failed" as const,
    userId,
    to,
    amountDue,
  };

  if (!isMailAvailable()) {
    logEmailSkipped(logContext, "RESEND_API_KEY not configured");
    return;
  }

  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);

  const emailHtml = await render(
    createElement(PaymentFailedEmail, {
      mailBrand: mb,
      locale,
      userName,
      amountDue,
      billingPortalUrl: brandUrl(billingPortalUrl, mb),
    }),
  );

  const subject = t("paymentFailed.subject");

  return withEmailLogging(
    { ...logContext, subject },
    async () => {
      const response = await resend.emails.send({
        from: mb?.from ?? DEFAULT_FROM_EMAIL,
        to,
        subject,
        html: emailHtml,
      });

      if (response.error) {
        throw new Error(`Resend API error: ${JSON.stringify(response.error)}`);
      }

      return response;
    },
    userId ? { userId, emailType: "payment_failed" } : undefined,
  );
}

// ─── Trial Ending ───────────────────────────────────────────────────

interface SendTrialEndingEmailParams {
  organizationId?: string | null;
  to: string;
  userName: string;
  upgradeUrl: string;
  /** Hvornår prøven slutter; vises som dato i modtagerens sprog. */
  endsAt: Date;
  userId?: string;
  /**
   * Optional template key persisted as sent_emails.email_type. Defaults to
   * "trial_ending" (Alunta-driven). Use e.g. "trial_reminder_7d" /
   * "trial_reminder_1d" when you want to dedupe independently per cadence.
   */
  templateKey?: string;
  /**
   * TimeWren via Stripe: kortet trækkes, når prøven slutter. Beløbet (cent,
   * EUR) vises i modtagerens sprog.
   */
  charge?: { amountCents: number };
  idempotencyKey?: string;
}

export async function sendTrialEndingEmail({
  to,
  userName,
  upgradeUrl,
  endsAt,
  userId,
  organizationId,
  templateKey = "trial_ending",
  charge,
  idempotencyKey,
}: SendTrialEndingEmailParams) {
  if (
    await isTestEmailRecipientOrAllow(to, userId, organizationId ?? undefined)
  )
    return;
  const mb = await resolveMailBrand({ userId, email: to });
  const logContext = {
    emailType: "trial_ending" as const,
    to,
    userId,
  };

  if (!isMailAvailable()) {
    if (charge) throw new Error("Trial charge notice requires mail transport");
    logEmailSkipped(logContext, "RESEND_API_KEY not configured");
    return;
  }

  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);

  const intlLocale = toIntlLocale(locale);
  // Kalenderdage i samme tidszone som datoen nedenfor, så de passer sammen.
  const daysRemaining = copenhagenDaysBetween(new Date(), endsAt);
  const { html: emailHtml, text } = await renderEmail(
    createElement(TrialEndingEmail, {
      mailBrand: mb,
      locale,
      userName,
      daysRemaining,
      upgradeUrl: brandUrl(upgradeUrl, mb),
      endDate: endsAt.toLocaleDateString(intlLocale, {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Europe/Copenhagen",
      }),
      charge: charge && {
        amount: new Intl.NumberFormat(intlLocale, {
          style: "currency",
          currency: "EUR",
        }).format(charge.amountCents / 100),
      },
    }),
  );

  const when = trialWhen(daysRemaining, locale);
  const subject = t("trial.subject", { when });

  return withEmailLogging(
    { ...logContext, subject },
    async () => {
      const response = await resend.emails.send(
        {
          from: mb?.from ?? DEFAULT_FROM_EMAIL,
          to,
          subject,
          html: emailHtml,
          text,
        },
        idempotencyKey ? { idempotencyKey } : undefined,
      );

      if (response.error) {
        throw new Error("Failed to send trial ending email");
      }

      return response;
    },
    userId
      ? {
          userId,
          // TimeWren-varslet dedupliker pr. organisation (sent_emails).
          organizationId: organizationId ?? undefined,
          emailType: templateKey as
            | "trial_ending"
            | "trial_reminder_7d"
            | "trial_reminder_1d",
        }
      : undefined,
  );
}

// ─── First payment (Alunta, kun TimeTrack) ──────────────────────────

interface SendFirstPaymentEmailParams {
  to: string;
  userName: string;
  userId: string;
  organizationId: string | null;
  payment: FirstPayment;
  /** Det forrige varsel i prøven, når beløbet var et andet i samme valuta. */
  previous: { amountMinor: number; sentAt: Date } | null;
  stage: "first_payment_7d" | "first_payment_1d";
  subscriptionUrl: string;
  idempotencyKey: string;
}

/**
 * Servicemail før første betaling: plan, beløb, interval, dato og hvordan man
 * opsiger. Uden afmelding, for den gælder en aftalt betaling. Giver null, når
 * modtageren ikke må få mail (test, undertrykt adresse, TimeWren-konto), og
 * kaster, når den ikke blev afleveret (MailOutcomeUnknownError: måske).
 */
export async function sendFirstPaymentEmail({
  to,
  userName,
  userId,
  organizationId,
  payment,
  previous,
  stage,
  subscriptionUrl,
  idempotencyKey,
}: SendFirstPaymentEmailParams): Promise<{ messageId?: string } | null> {
  if (await isTestEmailRecipientOrAllow(to, userId, organizationId))
    return null;
  if (await resolveMailBrand({ userId, email: to })) return null;
  if (!isMailAvailable()) throw new Error("Mail transport not configured");

  const locale = await getRecipientLocale({ userId, email: to });
  const t = mailT("emailsBilling", locale);
  const intlLocale = toIntlLocale(locale);
  const date = (day: string | Date) =>
    (typeof day === "string"
      ? copenhagenDayStart(day)
      : day
    ).toLocaleDateString(intlLocale, {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Europe/Copenhagen",
    });
  const money = new Intl.NumberFormat(intlLocale, {
    style: "currency",
    currency: payment.currency,
  });
  const minorDigits = money.resolvedOptions().maximumFractionDigits ?? 2;
  const amount = (minor: number) => money.format(minor / 10 ** minorDigits);
  const when = trialWhen(
    copenhagenDaysBetween(new Date(), copenhagenDayStart(payment.date)),
    locale,
  );

  const { html, text } = await renderEmail(
    createElement(FirstPaymentEmail, {
      locale,
      userName,
      when,
      planTier: payment.planTier,
      amount: amount(payment.amountMinor),
      hasVat: payment.vatMinor > 0,
      previous: previous
        ? {
            date: date(previous.sentAt),
            amount: amount(previous.amountMinor),
          }
        : undefined,
      interval: payment.interval,
      paymentDate: date(payment.date),
      trialEndDate: date(payment.trialEnd),
      subscriptionUrl,
    }),
  );
  const subject = t("firstPayment.subject", { when });
  let delivered: { messageId?: string } | null = null;

  await withEmailLogging(
    { emailType: stage, to, userId, subject },
    async () => {
      const send = () =>
        resend.emails.send(
          { from: DEFAULT_FROM_EMAIL, to, subject, html, text },
          { idempotencyKey },
        );
      let response = await send();
      if (response.error && isOutcomeUnknown(response.error)) {
        response = await send();
      }
      if (response.error) {
        const message = "Failed to send first payment email";
        if (isOutcomeUnknown(response.error)) {
          throw new MailOutcomeUnknownError(message);
        }
        throw new Error(message);
      }
      delivered = { messageId: response.data?.id };
      return response;
    },
    {
      userId,
      organizationId: organizationId ?? undefined,
      emailType: stage,
    },
  );

  return delivered;
}

// ─── Trial Expired (nu på Gratis) ───────────────────────────────────

interface SendTrialExpiredEmailParams {
  to: string;
  userName: string;
  upgradeUrl: string;
  userId: string;
  organizationId?: string | null;
  pausedMembers: string[];
  activeClients: number;
  maxSeats: number;
  maxActiveClients: number;
  /** Samme nøgle ved et genoptaget forsøg, så Resend ikke sender to gange. */
  idempotencyKey: string;
  /**
   * Køens overdragelse: kaldes, når mailen er klar, umiddelbart før
   * transporten. Giver den false, sendes intet.
   */
  handOver: () => Promise<boolean>;
}

/**
 * Mailen kan være afleveret: Resend svarede ikke (netværk, timeout) eller var
 * midt i et kald med samme nøgle. Køen må ikke sende den igen med en ny
 * nøgle, for så kunne ejeren få to mails.
 */
export class MailOutcomeUnknownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailOutcomeUnknownError";
  }
}

/**
 * Er udfaldet af et fejlet Resend-kald ukendt? Et svar med en statuskode
 * (4xx, 5xx) betyder, at Resend ikke sendte mailen. Uden statuskode kom der
 * intet svar, og 409 er et igangværende kald med samme idempotensnøgle. Kun
 * Resend: SMTP har ingen idempotensnøgle, så en fejl dér behandles som en
 * afvisning og prøves igen ved næste kørsel.
 */
function isOutcomeUnknown(error: unknown): boolean {
  if (getMailTransport() !== "resend") return false;
  const status = (error as { statusCode?: number | null } | null)?.statusCode;
  return status == null || status === 409;
}

export interface TrialExpiredDelivery {
  subject: string;
  messageId?: string;
}

/**
 * "Din prøve er slut, du er nu på Gratis" til ejeren (#1290). Sendes fra
 * køen i trial-expire-cronen (deliverTrialExpiredNotices), som også skriver
 * leveringsloggen. Giver emne og Resend-id, når mailen er afleveret, null når
 * den ikke skal sendes til modtageren (testkonto, syntetisk eller undertrykt
 * adresse, eller handOver sagde nej), og kaster, når Resend afviser den eller transporten mangler, så
 * køen prøver igen. Uden svar fra Resend prøves én gang til med samme nøgle
 * (Resend sender den højst én gang); er udfaldet stadig ukendt, kastes
 * MailOutcomeUnknownError.
 */
export async function sendTrialExpiredEmail({
  to,
  userName,
  upgradeUrl,
  userId,
  organizationId,
  pausedMembers,
  activeClients,
  maxSeats,
  maxActiveClients,
  idempotencyKey,
  handOver,
}: SendTrialExpiredEmailParams): Promise<TrialExpiredDelivery | null> {
  if (
    await isTestEmailRecipientOrAllow(to, userId, organizationId ?? undefined)
  )
    return null;
  const mb = await resolveMailBrand({ userId, email: to });
  const logContext = {
    emailType: "trial_expired" as const,
    to,
    userId,
  };

  if (!isMailAvailable()) {
    logEmailSkipped(logContext, "RESEND_API_KEY not configured");
    // Ikke et fravalg for modtageren: køen prøver igen ved næste kørsel.
    throw new Error("Mail transport not configured");
  }

  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);

  const { html, text } = await renderEmail(
    createElement(TrialExpiredEmail, {
      mailBrand: mb,
      locale,
      userName,
      upgradeUrl: brandUrl(upgradeUrl, mb),
      pausedMembers,
      activeClients,
      maxSeats,
      maxActiveClients,
    }),
  );

  const subject = t("trialExpired.subject");
  let delivered: TrialExpiredDelivery | null = null;

  await withEmailLogging(
    { ...logContext, subject },
    async () => {
      const send = () =>
        resend.emails.send(
          {
            from: mb?.from ?? DEFAULT_FROM_EMAIL,
            to,
            subject,
            html,
            text,
          },
          { idempotencyKey },
        );
      let response = await send();
      if (response.error && isOutcomeUnknown(response.error)) {
        response = await send();
      }

      if (response.error) {
        const message = `Resend API error: ${JSON.stringify(response.error)}`;
        if (isOutcomeUnknown(response.error)) {
          throw new MailOutcomeUnknownError(message);
        }
        throw new Error(message);
      }

      delivered = { subject, messageId: response.data?.id };

      return response;
    },
    {
      userId,
      organizationId: organizationId ?? undefined,
      emailType: "trial_expired",
    },
    handOver,
  );

  return delivered;
}

// ─── Cancellation Confirmed ─────────────────────────────────────────

/** Betalte ekstra pladser, der løber videre efter planen (#1683). */
function paidSeatLines(
  seats: readonly Pick<PaidSeats, "quantity" | "endsAt">[],
  locale: string,
) {
  const byDate = new Map<string, number>();
  for (const s of seats) {
    const date = s.endsAt.toLocaleDateString(toIntlLocale(locale), {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Europe/Copenhagen",
    });
    byDate.set(date, (byDate.get(date) ?? 0) + s.quantity);
  }
  return [...byDate].map(([date, count]) => ({ count, date }));
}

interface SendCancellationConfirmedEmailParams {
  to: string;
  userName: string;
  endDate: string;
  paidSeats?: Pick<PaidSeats, "quantity" | "endsAt">[];
  /** Den seneste faktura er ikke betalt, se CancellationConfirmedEmail. */
  unpaid?: UnpaidCancellation;
  userId?: string;
  idempotencyKey?: string;
}

export async function sendCancellationConfirmedEmail({
  to,
  userName,
  endDate,
  paidSeats = [],
  unpaid,
  userId,
  idempotencyKey,
}: SendCancellationConfirmedEmailParams) {
  const mb = await resolveMailBrand({ userId, email: to });
  const logContext = {
    emailType: "cancellation_confirmed" as const,
    userId,
    to,
  };

  if (!isMailAvailable()) {
    logEmailSkipped(logContext, "RESEND_API_KEY not configured");
    return;
  }

  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);

  const emailHtml = await render(
    createElement(CancellationConfirmedEmail, {
      mailBrand: mb,
      locale,
      userName,
      endDate,
      unpaid,
      paidSeats: paidSeatLines(paidSeats, locale),
    }),
  );

  const subject = t("cancel.subject");

  return withEmailLogging(
    { ...logContext, subject },
    async () => {
      const response = await resend.emails.send(
        {
          from: mb?.from ?? DEFAULT_FROM_EMAIL,
          to,
          subject,
          html: emailHtml,
        },
        idempotencyKey ? { idempotencyKey } : undefined,
      );

      if (response.error) {
        throw new Error(`Resend API error: ${JSON.stringify(response.error)}`);
      }

      return response;
    },
    userId ? { userId, emailType: "cancellation_confirmed" } : undefined,
  );
}

// ─── Plan Ending / Plan Ended ───────────────────────────────────────

interface SendPlanEndEmailParams {
  kind: PlanEndKind;
  to: string;
  userName: string;
  userId: string;
  organizationId: string | null;
  endsAt: Date;
  paidSeats?: Pick<PaidSeats, "quantity" | "endsAt">[];
  exportUrl: string;
  idempotencyKey: string;
  /** Tager afsendelsen og tjekker modtageren igen lige før transporten. */
  handOver: () => Promise<boolean>;
}

/**
 * Servicemail før og efter, at et opsagt abonnement slutter (#1298). Kun
 * deliverPlanEndNotices kalder den. Giver Resend-id'et, og kaster
 * DeliveryRejected, når mailen med sikkerhed ikke er sendt.
 */
export async function sendPlanEndEmail({
  kind,
  to,
  userName,
  userId,
  organizationId,
  endsAt,
  paidSeats = [],
  exportUrl,
  idempotencyKey,
  handOver,
}: SendPlanEndEmailParams): Promise<string | null> {
  const mb = await resolveMailBrand({ userId, email: to });
  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);
  const endDate = endsAt.toLocaleDateString(toIntlLocale(locale), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Copenhagen",
  });
  const { html, text } = await renderEmail(
    createElement(PlanEndEmail, {
      mailBrand: mb,
      locale,
      kind,
      userName,
      endDate,
      exportUrl: brandUrl(exportUrl, mb),
      maxSeats: FREE_MAX_SEATS,
      maxActiveClients: FREE_MAX_ACTIVE_CLIENTS,
      paidSeats: paidSeatLines(paidSeats, locale),
    }),
  );
  const emailType = kind === "ending" ? "plan_ending" : "plan_ended";
  const subject = t(
    kind === "ending" ? "planEnding.subject" : "planEnded.subject",
    { date: endDate },
  );
  let messageId: string | null = null;
  await withEmailLogging(
    { emailType, to, subject, userId },
    async () => {
      const response = await resend.emails.send(
        { from: mb?.from ?? DEFAULT_FROM_EMAIL, to, subject, html, text },
        { idempotencyKey },
      );
      if (response.error) {
        throw deliveryError(
          `Failed to send ${emailType} email`,
          response.error.statusCode,
        );
      }
      messageId = response.data?.id ?? null;
      return response;
    },
    { userId, organizationId: organizationId ?? undefined, emailType },
    handOver,
  );
  return messageId;
}

// ─── Pause Requested ────────────────────────────────────────────────

/** Højst én kvittering pr. bruger i dette vindue (sent_emails). */
const PAUSE_RECEIPT_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

interface SendPauseRequestedEmailParams {
  to: string;
  userName: string;
  months: number;
  subscriptionUrl: string;
  userId: string;
}

/**
 * Kvittering til kunden for en anmodning om pause (#1292). Pausen sættes
 * manuelt, så mailen lover kun, at vi vender tilbage.
 */
export async function sendPauseRequestedEmail({
  to,
  userName,
  months,
  subscriptionUrl,
  userId,
}: SendPauseRequestedEmailParams) {
  const mb = await resolveMailBrand({ userId, email: to });
  const logContext = {
    emailType: "pause_requested" as const,
    userId,
    to,
  };

  if (!isMailAvailable()) {
    logEmailSkipped(logContext, "RESEND_API_KEY not configured");
    return;
  }
  if (
    await wasEmailSentRecently(
      userId,
      "pause_requested",
      PAUSE_RECEIPT_DEDUPE_MS,
    )
  ) {
    logEmailSkipped(logContext, "already_sent_recently");
    return;
  }

  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);

  const { html, text } = await renderEmail(
    createElement(PauseRequestedEmail, {
      mailBrand: mb,
      locale,
      userName,
      months,
      subscriptionUrl: brandUrl(subscriptionUrl, mb),
    }),
  );

  const subject = t("pause.subject");

  return withEmailLogging(
    { ...logContext, subject },
    async () => {
      const response = await resend.emails.send({
        from: mb?.from ?? DEFAULT_FROM_EMAIL,
        to,
        subject,
        html,
        text,
      });

      if (response.error) {
        throw new Error("Failed to send pause request email");
      }

      return response;
    },
    { userId, emailType: "pause_requested" },
  );
}

// ─── Payment Reminder (Dunning) ─────────────────────────────────────

interface SendPaymentReminderEmailParams {
  to: string;
  userName: string;
  urgency: "warning" | "urgent" | "cardUpdate";
  daysOverdue: number;
  billingPortalUrl: string;
  userId?: string;
  /** Betalingslink til én faktura (#1299). Udeladt: mailen er som hidtil. */
  payment?: { url: string; invoice: LinkInvoice };
}

export async function sendPaymentReminderEmail({
  to,
  userName,
  urgency,
  daysOverdue,
  billingPortalUrl,
  userId,
  payment,
}: SendPaymentReminderEmailParams) {
  const mb = await resolveMailBrand({ userId, email: to });
  // Typen pr. niveau lader dunning-cron'en deduplikere uden at læse det
  // oversatte emne (#1108).
  const emailType =
    urgency === "cardUpdate"
      ? ("churn_card_update" as const)
      : urgency === "urgent"
        ? ("dunning_urgent" as const)
        : ("dunning_warning" as const);
  const logContext = {
    emailType,
    to,
    urgency,
    daysOverdue,
  };

  if (!isMailAvailable()) {
    logEmailSkipped(logContext, "RESEND_API_KEY not configured");
    return;
  }

  const locale = await getRecipientLocale({
    userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsBilling", locale, mb?.key);

  if (payment && urgency !== "cardUpdate") {
    const values = {
      brand: (mb?.brand ?? buildBrand).name,
      number: payment.invoice.number,
    };
    const subject =
      urgency === "urgent"
        ? t("paymentInvoice.subjectUrgent", values)
        : t("paymentInvoice.subjectWarning", values);
    const { html, text } = await renderEmail(
      createElement(PaymentInvoiceEmail, {
        mailBrand: mb,
        locale,
        userName,
        urgency,
        invoiceNumber: payment.invoice.number,
        amount: formatOutstanding(payment.invoice, locale),
        payUrl: brandUrl(payment.url, mb),
        subscriptionUrl: brandUrl(billingPortalUrl, mb),
      }),
    );
    return withEmailLogging(
      { ...logContext, subject },
      async () => {
        const response = await resend.emails.send({
          from: mb?.from ?? DEFAULT_FROM_EMAIL,
          to,
          subject,
          html,
          text,
        });
        if (response.error) {
          throw new Error(
            `Resend API error: ${JSON.stringify(response.error)}`,
          );
        }
        return response;
      },
      userId ? { userId, emailType } : undefined,
    );
  }

  const emailHtml = await render(
    createElement(PaymentReminderEmail, {
      mailBrand: mb,
      locale,
      userName,
      urgency,
      daysOverdue,
      billingPortalUrl: brandUrl(billingPortalUrl, mb),
    }),
  );

  const subject =
    urgency === "cardUpdate"
      ? t("paymentReminder.subjectCardUpdate", {
          brand: (mb?.brand ?? buildBrand).name,
        })
      : urgency === "urgent"
        ? t("paymentReminder.subjectUrgent")
        : t("paymentReminder.subjectWarning");

  return withEmailLogging(
    { ...logContext, subject },
    async () => {
      const response = await resend.emails.send({
        from: mb?.from ?? DEFAULT_FROM_EMAIL,
        to,
        subject,
        html: emailHtml,
      });

      if (response.error) {
        throw new Error(`Resend API error: ${JSON.stringify(response.error)}`);
      }

      return response;
    },
    userId ? { userId, emailType } : undefined,
  );
}
