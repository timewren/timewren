import {
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { accountBrand } from "@/lib/auth/account-brand";
import { getAppUrl } from "@/lib/config";
import { db } from "@/lib/db";
import {
  emailDeliveryLogs,
  members,
  subscriptions,
  users,
} from "@/lib/db/schema";
import {
  MailOutcomeUnknownError,
  sendTrialExpiredEmail,
} from "@/lib/email/billing";
import { subscriptionSettingsUrl } from "@/lib/org-link";
import { excludeTestSubscription } from "@/lib/test-accounts";
import { type CronFailure, cronFailure } from "@/lib/utils/sentry";
import { subscriptionPreferenceOrder } from "./governing-subscription";
import type { FreeSeatCandidate } from "./plan-gate";
import {
  countActiveClients,
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
  FREE_TIER_SUBSCRIPTION_FIELDS,
  freeSeatHolderIds,
} from "./plan-limits";
import { isStripeBillingBrand } from "./timewren-stripe";
import {
  TRIAL_EXPIRED_PENDING,
  TRIAL_EXPIRED_PREPARING,
  TRIAL_EXPIRED_TEMPLATE,
  trialExpiredSubscriptionId,
} from "./trial-expired-queue";

export { queueTrialExpiredNotice } from "./trial-expired-queue";

export type TrialExpiredNoticeResult =
  | "sent"
  | "skipped_already_sent"
  | "skipped_no_subscription"
  | "skipped_not_free"
  | "skipped_no_recipient"
  | "skipped_demo"
  | "skipped_not_sent";

// Samme vindue som trial-reminder: en prøve, der genstartes og udløber igen
// inden for 30 dage, giver ikke en mail til.
const DEDUPE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * En besked, der ikke kunne afleveres (Resend nede), prøves igen ved hver
 * kørsel i så mange dage. Derefter er nyheden for gammel, og rækken står som
 * "failed" i mail-overvågningen.
 */
export const TRIAL_EXPIRED_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Status på en kø-række, der er givet til mailtransporten. Står rækken stadig
 * sådan, døde kørslen under eller efter afsendelsen, eller den kunne ikke
 * skrive resultatet, og ingen ved, om mailen er afleveret.
 */
const TRIAL_EXPIRED_SENDING = "sending";

/** errorMessage på en række, der måske er afleveret. Sendes aldrig igen. */
const OUTCOME_UNKNOWN = "delivery outcome unknown";

/**
 * Så længe kan en kørsel arbejde på en række. Står den stadig som
 * "preparing" eller "sending" efter det, er kørslen død: en række, der ikke
 * nåede transporten, tages igen, og en, der gjorde, opgives.
 */
const TRIAL_EXPIRED_STALE_MS = 15 * 60 * 1000;

interface MemberRow extends FreeSeatCandidate {
  name: string | null;
  email: string | null;
}

interface Recipient {
  id: string;
  email: string | null;
  name: string | null;
  isDemo: boolean | null;
}

/**
 * Medlemmerne, der mister adgangen på Gratis (alle ud over FREE_MAX_SEATS i
 * freeSeatHolderIds' rækkefølge), som navne til mailen. Samme regel som
 * isFreeTierMemberLocked, så mailen og muren altid nævner de samme personer.
 */
function pausedMemberNames(rows: readonly MemberRow[]): string[] {
  if (rows.length <= FREE_MAX_SEATS) return [];
  const holders = freeSeatHolderIds(rows);
  return rows
    .filter((r) => !holders.has(r.userId))
    .map((r) => r.name?.trim() || r.email || "")
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "da"));
}

/**
 * Modtageren og medlemslisten. I en organisation er modtageren den aktuelle
 * ejer (members.role = owner), ikke brugeren på abonnementsrækken, som kan
 * have overdraget og forladt organisationen. Ejer og medlemmer kommer fra
 * samme forespørgsel, så listen aldrig går til en, der ikke længere er ejer.
 * Uden ejer sendes intet. Uden organisation er det rækkens bruger.
 */
async function findAudience(sub: {
  id: string;
  userId: string;
  organizationId: string | null;
}): Promise<{ recipient: Recipient; memberRows: MemberRow[] } | null> {
  let recipient: Recipient | undefined;
  let memberRows: MemberRow[] = [];
  if (sub.organizationId) {
    const rows = await db
      .select({
        userId: members.userId,
        role: members.role,
        createdAt: members.createdAt,
        name: users.name,
        email: users.email,
        isDemo: users.isDemo,
      })
      .from(members)
      .innerJoin(users, eq(members.userId, users.id))
      .where(eq(members.organizationId, sub.organizationId))
      .orderBy(asc(members.createdAt));
    const owner = rows.find((r) => r.role === "owner");
    if (!owner) return null;
    recipient = {
      id: owner.userId,
      email: owner.email,
      name: owner.name,
      isDemo: owner.isDemo,
    };
    memberRows = rows;
  } else {
    [recipient] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        isDemo: users.isDemo,
      })
      .from(users)
      .where(eq(users.id, sub.userId))
      .limit(1);
  }
  if (!recipient) return null;

  // Ingen testkonti og test-organisationer (som trial-reminder).
  const [real] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .innerJoin(users, eq(users.id, recipient.id))
    .where(and(eq(subscriptions.id, sub.id), excludeTestSubscription()))
    .limit(1);
  if (!real) return null;
  return { recipient, memberRows };
}

/** Abonnementet står stadig på Gratis. */
function stillFree(
  subscriptionId: string,
  organizationId: string | null,
  stripe: boolean,
): SQL {
  // Check the winning row in the handover statement, not in an earlier read.
  const governing = organizationId
    ? db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(eq(subscriptions.organizationId, organizationId))
        .orderBy(...subscriptionPreferenceOrder(stripe))
        .limit(1)
    : null;
  return exists(
    db
      .select({ one: sql`1` })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.id, subscriptionId),
          governing
            ? eq(subscriptions.id, governing)
            : sql`${subscriptions.organizationId} is null`,
          eq(subscriptions.status, FREE_TIER_SUBSCRIPTION_FIELDS.status),
          eq(subscriptions.planTier, FREE_TIER_SUBSCRIPTION_FIELDS.planTier),
        ),
      ),
  );
}

const otherLog = alias(emailDeliveryLogs, "other_log");

/**
 * En anden række for abonnementet er sendt, givet til transporten eller måske
 * afleveret inden for 30 dage.
 */
function sentBefore(subscriptionId: string, logId: string) {
  return db
    .select({ one: sql`1` })
    .from(otherLog)
    .where(
      and(
        eq(otherLog.templateType, TRIAL_EXPIRED_TEMPLATE),
        or(
          inArray(otherLog.status, ["sent", TRIAL_EXPIRED_SENDING]),
          and(
            eq(otherLog.status, "failed"),
            eq(otherLog.errorMessage, OUTCOME_UNKNOWN),
          ),
        ),
        ne(otherLog.id, logId),
        sql`${otherLog.metadata}->>'subscriptionId' = ${subscriptionId}`,
        gte(otherLog.sentAt, new Date(Date.now() - DEDUPE_WINDOW_MS)),
      ),
    );
}

/** Kø-rækken tilhører stadig dette forsøg (samme status og tidspunkt). */
function attempt(
  logId: string,
  claimedAt: Date,
  status: string | readonly string[],
): SQL {
  return and(
    eq(emailDeliveryLogs.id, logId),
    typeof status === "string"
      ? eq(emailDeliveryLogs.status, status)
      : inArray(emailDeliveryLogs.status, [...status]),
    eq(emailDeliveryLogs.sentAt, claimedAt),
  ) as SQL;
}

type TrialExpiredNotice =
  | {
      result: "sent";
      to: string;
      subject: string;
      userId: string;
      messageId?: string;
    }
  | { result: Exclude<TrialExpiredNoticeResult, "sent"> }
  /** Ejeren skiftede undervejs: tilbage i køen, så den nye ejer får mailen. */
  | { result: "owner_changed" }
  /** En anden kørsel har taget rækken. */
  | { result: "claim_lost" };

/**
 * Send "din prøve er slut, du er nu på Gratis" til ejeren af abonnementet
 * (#1290), men kun hvis rækken stadig er på Gratis: en plan købt efter, at
 * beskeden kom i kø, giver ingen mail. Deduplikeres pr. abonnement via
 * email_delivery_logs, så en genkørsel eller en genstartet prøve ikke sender
 * mailen igen inden for 30 dage.
 *
 * Når mailen er renderet og alle opslag er lavet, også mailfunktionens egne,
 * flytter én UPDATE umiddelbart før transporten (handOver) rækken fra
 * "preparing" til "sending", men kun hvis forsøget stadig er dette, rækken
 * stadig er på Gratis, modtageren stadig er organisationens ejer, og ingen
 * anden række er sendt. Et køb, et ejerskifte eller en anden kørsel, der
 * lander under opslagene, stopper altså mailen. Kaster, hvis afleveringen
 * fejler (MailOutcomeUnknownError, når mailen måske er afleveret).
 */
async function notifyTrialExpired(
  subscriptionId: string,
  delivery: { logId: string; claimedAt: Date },
): Promise<TrialExpiredNotice> {
  const { logId, claimedAt } = delivery;
  const [sub] = await db
    .select({
      id: subscriptions.id,
      userId: subscriptions.userId,
      organizationId: subscriptions.organizationId,
      status: subscriptions.status,
      planTier: subscriptions.planTier,
    })
    .from(subscriptions)
    .where(eq(subscriptions.id, subscriptionId))
    .limit(1);
  if (!sub) return { result: "skipped_no_subscription" };
  if (
    sub.status !== FREE_TIER_SUBSCRIPTION_FIELDS.status ||
    sub.planTier !== FREE_TIER_SUBSCRIPTION_FIELDS.planTier
  ) {
    return { result: "skipped_not_free" };
  }

  const audience = await findAudience(sub);
  const to = audience?.recipient.email;
  if (!audience || !to) return { result: "skipped_no_recipient" };
  const { recipient, memberRows } = audience;
  if (recipient.isDemo) return { result: "skipped_demo" };

  const [already] = await sentBefore(sub.id, logId).limit(1);
  if (already) return { result: "skipped_already_sent" };

  const activeClients = await countActiveClients(
    db,
    sub.organizationId,
    sub.userId,
  );

  const isOwner = sub.organizationId
    ? exists(
        db
          .select({ one: sql`1` })
          .from(members)
          .where(
            and(
              eq(members.organizationId, sub.organizationId),
              eq(members.userId, recipient.id),
              eq(members.role, "owner"),
            ),
          ),
      )
    : undefined;
  const freeAtHandover = stillFree(
    sub.id,
    sub.organizationId,
    isStripeBillingBrand(await accountBrand(db, recipient.id)),
  );
  let refused = false;
  const handOver = async () => {
    const [handedOver] = await db
      .update(emailDeliveryLogs)
      .set({ status: TRIAL_EXPIRED_SENDING })
      .where(
        and(
          attempt(logId, claimedAt, TRIAL_EXPIRED_PREPARING),
          freeAtHandover,
          isOwner,
          notExists(sentBefore(sub.id, logId)),
        ),
      )
      .returning({ id: emailDeliveryLogs.id });
    refused = !handedOver;
    return !refused;
  };

  const delivered = await sendTrialExpiredEmail({
    to,
    userName: recipient.name || to,
    upgradeUrl: sub.organizationId
      ? subscriptionSettingsUrl(getAppUrl(), sub.organizationId)
      : `${getAppUrl()}/dashboard/settings/subscription`,
    userId: recipient.id,
    organizationId: sub.organizationId,
    pausedMembers: pausedMemberNames(memberRows),
    activeClients,
    maxSeats: FREE_MAX_SEATS,
    maxActiveClients: FREE_MAX_ACTIVE_CLIENTS,
    idempotencyKey: `trial-expired/${logId}/${claimedAt.getTime()}`,
    handOver,
  });
  if (refused) {
    // Hvad ændrede sig under opslagene?
    const [mine] = await db
      .select({ id: emailDeliveryLogs.id })
      .from(emailDeliveryLogs)
      .where(attempt(logId, claimedAt, TRIAL_EXPIRED_PREPARING));
    if (!mine) return { result: "claim_lost" };
    const [free] = await db
      .select({ id: emailDeliveryLogs.id })
      .from(emailDeliveryLogs)
      .where(and(eq(emailDeliveryLogs.id, logId), freeAtHandover));
    if (!free) return { result: "skipped_not_free" };
    const [sent] = await sentBefore(sub.id, logId).limit(1);
    if (sent) return { result: "skipped_already_sent" };
    return { result: "owner_changed" };
  }
  if (!delivered) return { result: "skipped_not_sent" };
  return {
    result: "sent",
    to,
    subject: delivered.subject,
    userId: recipient.id,
    messageId: delivered.messageId,
  };
}

export interface DeliverTrialExpiredNoticesResult {
  sent: number;
  skipped: number;
  /** Fejlede nu, prøves igen ved næste kørsel. */
  failed: number;
  /** Opgivet efter TRIAL_EXPIRED_RETRY_MS, eller måske afleveret. */
  expired: number;
}

/**
 * Send alle "din prøve er slut"-beskeder i kø, også dem, en tidligere kørsel
 * ikke fik afleveret. Køen er rækkerne i email_delivery_logs med status
 * "pending". En kørsel tager en række ("preparing", sent_at = tidspunktet),
 * og tidspunktet er forsøgets kendetegn: hver senere statusændring kræver
 * det, så en kørsel aldrig overskriver en andens resultat. Rækken får
 * "sending" lige før transporten (se notifyTrialExpired) og bagefter "sent"
 * med modtager og emne, "skipped", når den ikke skal sendes, og "pending"
 * igen, når Resend afviste den eller ejeren skiftede. Er udfaldet ukendt, får
 * den "failed" (OUTCOME_UNKNOWN) og sendes aldrig igen.
 *
 * En kørsel, der døde, før mailen nåede transporten, efterlader "preparing",
 * og rækken tages igen efter TRIAL_EXPIRED_STALE_MS. En, der døde efter,
 * efterlader "sending", og den opgives som OUTCOME_UNKNOWN. En besked, der er
 * for gammel, får "failed".
 */
export async function deliverTrialExpiredNotices(
  now: Date = new Date(),
  failures: CronFailure[] = [],
): Promise<DeliverTrialExpiredNoticesResult> {
  const cutoff = new Date(now.getTime() - TRIAL_EXPIRED_RETRY_MS);
  const stale = new Date(now.getTime() - TRIAL_EXPIRED_STALE_MS);
  const waiting = and(
    eq(emailDeliveryLogs.templateType, TRIAL_EXPIRED_TEMPLATE),
    or(
      eq(emailDeliveryLogs.status, TRIAL_EXPIRED_PENDING),
      and(
        eq(emailDeliveryLogs.status, TRIAL_EXPIRED_PREPARING),
        lt(emailDeliveryLogs.sentAt, stale),
      ),
    ),
  );

  const expired = await db
    .update(emailDeliveryLogs)
    .set({ status: "failed", errorMessage: "gave up after retries" })
    .where(and(waiting, lt(emailDeliveryLogs.createdAt, cutoff)))
    .returning({ id: emailDeliveryLogs.id });

  const abandoned = await db
    .update(emailDeliveryLogs)
    .set({ status: "failed", errorMessage: OUTCOME_UNKNOWN })
    .where(
      and(
        eq(emailDeliveryLogs.templateType, TRIAL_EXPIRED_TEMPLATE),
        eq(emailDeliveryLogs.status, TRIAL_EXPIRED_SENDING),
        lt(emailDeliveryLogs.sentAt, stale),
      ),
    )
    .returning({ id: emailDeliveryLogs.id });

  const queue = await db
    .select({
      id: emailDeliveryLogs.id,
      status: emailDeliveryLogs.status,
      sentAt: emailDeliveryLogs.sentAt,
      subscriptionId: trialExpiredSubscriptionId,
    })
    .from(emailDeliveryLogs)
    .where(waiting)
    .orderBy(emailDeliveryLogs.createdAt);

  const out: DeliverTrialExpiredNoticesResult = {
    sent: 0,
    skipped: 0,
    failed: 0,
    expired: expired.length + abandoned.length,
  };
  // En opgivet besked når aldrig ejeren.
  for (const { id } of [...expired, ...abandoned]) {
    failures.push(cronFailure(id, "trial_expired blev opgivet"));
  }
  for (const row of queue) {
    // Kun én kørsel kan tage rækken: den skal stå, som den blev læst.
    const [claimed] = await db
      .update(emailDeliveryLogs)
      .set({ status: TRIAL_EXPIRED_PREPARING, sentAt: new Date() })
      .where(
        row.status === TRIAL_EXPIRED_PENDING
          ? and(
              eq(emailDeliveryLogs.id, row.id),
              eq(emailDeliveryLogs.status, TRIAL_EXPIRED_PENDING),
            )
          : attempt(row.id, row.sentAt, TRIAL_EXPIRED_PREPARING),
      )
      .returning({ sentAt: emailDeliveryLogs.sentAt });
    if (!claimed) continue;
    const claimedAt = claimed.sentAt;
    const finish = (
      from: string | readonly string[],
      set: Partial<typeof emailDeliveryLogs.$inferInsert>,
    ) =>
      db
        .update(emailDeliveryLogs)
        .set(set)
        .where(attempt(row.id, claimedAt, from));

    let notice: TrialExpiredNotice;
    try {
      notice = await notifyTrialExpired(row.subscriptionId, {
        logId: row.id,
        claimedAt,
      });
    } catch (err) {
      const unknown = err instanceof MailOutcomeUnknownError;
      console.error(
        `[trial-expire] Failed to send trial_expired for ${row.subscriptionId}${unknown ? " (outcome unknown)" : ""}`,
      );
      failures.push(cronFailure(row.subscriptionId ?? undefined, err));
      if (unknown) {
        // Måske afleveret: et nyt forsøg kunne give ejeren to mails.
        await finish(TRIAL_EXPIRED_SENDING, {
          status: "failed",
          errorMessage: OUTCOME_UNKNOWN,
        }).catch(() => {});
        out.expired++;
      } else {
        // Ikke sendt (afvist, eller fejlen kom før transporten): tilbage i
        // køen til næste kørsel, som giver forsøget en ny nøgle.
        await finish([TRIAL_EXPIRED_PREPARING, TRIAL_EXPIRED_SENDING], {
          status: TRIAL_EXPIRED_PENDING,
          errorMessage: "send failed, will retry",
        }).catch(() => {});
        out.failed++;
      }
      continue;
    }

    try {
      if (notice.result === "sent") {
        await finish(TRIAL_EXPIRED_SENDING, {
          status: "sent",
          to: notice.to,
          subject: notice.subject.slice(0, 500),
          userId: notice.userId,
          messageId: notice.messageId ?? null,
          errorMessage: null,
        });
        out.sent++;
      } else if (notice.result === "owner_changed") {
        await finish(TRIAL_EXPIRED_PREPARING, {
          status: TRIAL_EXPIRED_PENDING,
          errorMessage: "owner changed, will retry",
        });
        out.failed++;
      } else if (notice.result !== "claim_lost") {
        await finish([TRIAL_EXPIRED_PREPARING, TRIAL_EXPIRED_SENDING], {
          status: "skipped",
          errorMessage: notice.result,
        });
        out.skipped++;
      }
    } catch {
      // Rækken står som "preparing" eller "sending" og ryddes op af en senere
      // kørsel; en sendt mail sendes aldrig igen.
      console.error(
        `[trial-expire] Failed to record trial_expired for ${row.subscriptionId}`,
      );
      out.failed++;
    }
  }
  return out;
}
