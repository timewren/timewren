import { and, eq, gte, inArray, like } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  emailPreferences,
  members,
  sentEmails,
  subscriptions,
  users,
} from "@/lib/db/schema";
import { sendPaymentReminderEmail } from "@/lib/email/billing";
import { sendDripNeedHelpEmail } from "@/lib/email/drip";
import { isRecipientSuppressed } from "@/lib/email/logger";
import { isTestEmailRecipient } from "@/lib/email/test-recipient";
import { isMailAvailable } from "@/lib/email/transport";
import {
  DRIP_COOLDOWN_HOURS,
  isWithinDripSendWindow,
} from "@/lib/onboarding/activation";
import { appUrlEnv } from "@/lib/runtime-env";
import { isStoreManaged } from "@/lib/store-billing/state";
import { isTestAccountEmail } from "@/lib/test-accounts";
import type { ChurnPlaybook } from "./churn-playbooks";
import type { ChurnRiskUser } from "./churn-risk";

const DAY_MS = 86_400_000;
/** Dunning sender sidste rykker på dag 7; kortmailen kommer tidligst ugen efter. */
const CARD_UPDATE_MIN_PAST_DUE_DAYS = 14;
const BILLING_MAIL_TYPES = [
  "payment_failed",
  "dunning_reminder",
  "dunning_warning",
  "dunning_urgent",
  "churn_card_update",
];

/** Kundemails er fravalgt, indtil playbooken står i CHURN_PLAYBOOK_EMAILS. */
function isMailEnabled(playbookKey: string): boolean {
  return (process.env.CHURN_PLAYBOOK_EMAILS ?? "")
    .split(",")
    .some((key) => key.trim() === playbookKey);
}

function bookingUrl(): string | null {
  const url = process.env.ONBOARDING_BOOKING_URL?.trim();
  return url?.startsWith("https://") ? url : null;
}

/**
 * Sender playbookens mail til kunden (#1297). Giver true, når en mail er
 * sendt, og false, når den ikke skal sendes. Kaster, hvis afsendelsen fejler.
 */
export async function sendChurnPlaybookMail(
  playbook: ChurnPlaybook,
  risk: ChurnRiskUser,
  now: Date,
): Promise<boolean> {
  if (!playbook.mail || !isMailEnabled(playbook.key)) return false;
  if (!isMailAvailable() || !isWithinDripSendWindow(now)) return false;

  const user = await db.query.users.findFirst({
    where: eq(users.id, risk.userId),
    columns: { id: true, email: true, name: true, emailVerified: true },
  });
  if (!user || isTestAccountEmail(user.email)) return false;

  const sub = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.userId, user.id),
      eq(
        subscriptions.status,
        playbook.mail === "trial_booking" ? "trialing" : "past_due",
      ),
    ),
  });
  // Betalt i appen: ingen mails med web-links
  if (!sub || isStoreManaged(sub)) return false;
  // Opsagt: status står uændret, så kun disse felter viser det
  if (sub.cancelAtPeriodEnd || sub.canceledAt) return false;

  const orgId = sub.organizationId ?? undefined;
  if (await isTestEmailRecipient(user.email, user.id, orgId)) return false;
  // Afsenderen springer tavst over; så må vi ikke melde "sendt"
  if (await isRecipientSuppressed(user.email)) return false;

  if (playbook.mail === "trial_booking") {
    const url = bookingUrl();
    if (!url || !user.emailVerified) return false;
    if (!sub.trialEndsAt || sub.trialEndsAt <= now) return false;

    const prefs = await db.query.emailPreferences.findFirst({
      where: eq(emailPreferences.userId, user.id),
      columns: { dripEmails: true },
    });
    if (prefs?.dripEmails === false) return false;

    // Kun én gang pr. bruger
    const sentBefore = await db.query.sentEmails.findFirst({
      where: and(
        eq(sentEmails.userId, user.id),
        eq(sentEmails.emailType, "drip_trial_booking"),
      ),
      columns: { id: true },
    });
    if (sentBefore) return false;
    const recentDrip = await db.query.sentEmails.findFirst({
      where: and(
        eq(sentEmails.userId, user.id),
        like(sentEmails.emailType, "drip_%"),
        gte(
          sentEmails.sentAt,
          new Date(now.getTime() - DRIP_COOLDOWN_HOURS * 3_600_000),
        ),
      ),
      columns: { id: true },
    });
    if (recentDrip) return false;

    await sendDripNeedHelpEmail({
      to: user.email,
      userName: user.name,
      userId: user.id,
      // Playbooken matcher kun brugere, der har registreret tid før
      hasTimeEntries: true,
      bookingUrl: url,
    });
    return true;
  }

  const appUrl = appUrlEnv();
  if (!appUrl || !sub.pastDueSince) return false;
  const daysOverdue = Math.floor(
    (now.getTime() - sub.pastDueSince.getTime()) / DAY_MS,
  );
  if (daysOverdue < CARD_UPDATE_MIN_PAST_DUE_DAYS) return false;

  // Kun den, der stadig kan opdatere organisationens kort
  if (sub.organizationId) {
    const member = await db.query.members.findFirst({
      where: and(
        eq(members.userId, user.id),
        eq(members.organizationId, sub.organizationId),
      ),
      columns: { role: true },
    });
    if (member?.role !== "owner" && member?.role !== "admin") return false;
  }

  // Ikke oven i en betalingsmail fra den seneste uge, og kun én kortmail pr.
  // restance
  const weekAgo = now.getTime() - 7 * DAY_MS;
  const billingMails = await db.query.sentEmails.findMany({
    where: and(
      eq(sentEmails.userId, user.id),
      inArray(sentEmails.emailType, BILLING_MAIL_TYPES),
      gte(
        sentEmails.sentAt,
        new Date(Math.min(sub.pastDueSince.getTime(), weekAgo)),
      ),
    ),
    columns: { emailType: true, sentAt: true },
  });
  const blocked = billingMails.some(
    (mail) =>
      mail.sentAt.getTime() > weekAgo || mail.emailType === "churn_card_update",
  );
  if (blocked) return false;

  await sendPaymentReminderEmail({
    to: user.email,
    userName: user.name,
    urgency: "cardUpdate",
    daysOverdue,
    billingPortalUrl: `${appUrl}/dashboard/settings/subscription`,
    userId: user.id,
  });
  return true;
}
