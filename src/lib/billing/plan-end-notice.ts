import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alunta } from "@/lib/alunta";
import { accountBrand } from "@/lib/auth/account-brand";
import { getAppUrl } from "@/lib/config";
import { db } from "@/lib/db";
import {
  emailDeliveryLogs,
  emailPreferences,
  members,
  subscriptions,
  users,
} from "@/lib/db/schema";
import { sendPlanEndEmail } from "@/lib/email/billing";
import { DeliveryRejected } from "@/lib/email/delivery-rejection";
import { isTestEmailRecipient } from "@/lib/email/test-recipient";
import { isMailAvailable } from "@/lib/email/transport";
import { isStoreManaged } from "@/lib/store-billing/state";
import { type CronFailure, cronFailure } from "@/lib/utils/sentry";
import { resolveActiveSubscription } from "./governing-subscription";
import { isAfterMailStart, mailStart } from "./mail-start";
import { paidSeatsAfterPlan } from "./paid-seats-on-free";
import {
  cancelledOn,
  duePlanEndNotice,
  isContinuing,
  type PlanEnd,
} from "./plan-end";
import { isStripeBillingBrand } from "./timewren-stripe";
import { noticeId } from "./trial-ending-notice";

const START = "PLAN_END_NOTICE_FROM";

/** templateType i email_delivery_logs pr. mail. */
const TEMPLATE = { ending: "plan_ending", ended: "plan_ended" } as const;

/** Mailudbyderen sagde klart nej, så intet er sendt. Må prøves igen. */
const REJECTED = "rejected, will retry";
/** Måske afleveret. Sendes aldrig igen. */
const OUTCOME_UNKNOWN = "delivery outcome unknown";

/** Længste periode (et år) plus luft. Ældre opsigelser slås ikke op. */
const LOOKBACK_MS = 400 * 86_400_000;

type SubscriptionRow = typeof subscriptions.$inferSelect;

/**
 * Hvornår slutter abonnementet? Alunta spørges, for slutdatoen står ikke
 * altid på rækken, og et abonnement kan være genoptaget dér. Stripe-webhooken
 * skriver datoen på rækken. Den er slut, når webhooken har meldt det efter
 * datoen; blev den afbrudt før tid (fx manglende betaling), passer datoen ikke.
 */
async function findPlanEnd(
  sub: SubscriptionRow,
  stripe: boolean,
): Promise<PlanEnd | null> {
  if (sub.aluntaSubscriptionId) {
    const found = await alunta.subscriptions
      .get(sub.aluntaSubscriptionId)
      .catch((err: unknown) => {
        if (err instanceof Error && /Alunta API 404/.test(err.message)) {
          return null;
        }
        throw err;
      });
    if (!found) return null;
    const { data } = found;
    // Stoppet på grund af manglende betaling: rykkerne har sagt det
    if (data.end_reason === "payment_failure") return null;
    const endsAt = new Date(data.end_date ?? Number.NaN);
    if (Number.isNaN(endsAt.getTime())) return null;
    if (data.status === "under_cancellation") return { endsAt, ended: false };
    return ["cancelled", "canceled", "ended", "expired"].includes(data.status)
      ? { endsAt, ended: true }
      : null;
  }
  if (!stripe || !sub.stripeSubscriptionId || !sub.currentPeriodEnd) {
    return null;
  }
  return {
    endsAt: sub.currentPeriodEnd,
    ended: sub.status === "free" && sub.updatedAt >= sub.currentPeriodEnd,
  };
}

/** Må kontoen få mailen? En slettet konto er væk eller står som spærret. */
async function findRecipient(userId: string) {
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      emailVerified: users.emailVerified,
      banned: users.banned,
      isFlagged: users.isFlagged,
      isDemo: users.isDemo,
      dripEmails: emailPreferences.dripEmails,
    })
    .from(users)
    .leftJoin(emailPreferences, eq(emailPreferences.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (
    !user?.emailVerified ||
    user.banned ||
    user.isFlagged ||
    user.isDemo ||
    // Mailen er ikke reklame, men den, der har sagt nej til mails, får den ikke
    user.dripEmails === false
  ) {
    return null;
  }
  return user;
}

/**
 * Den mail, abonnementet skal have nu, eller null. Kun opsigelser på eller
 * efter PLAN_END_NOTICE_FROM, kun rækken, der styrer arbejdsområdet, kun
 * ejer/admin (det er dem, eksporten virker for) og ikke køb i appen. Har
 * brugeren en plan, der fortsætter, sendes intet.
 */
async function findNotice(subscriptionId: string, now: Date) {
  if (!mailStart(START, now.getTime())) return null;
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.id, subscriptionId))
    .limit(1);
  if (!sub || isStoreManaged(sub)) return null;
  const cancelled = cancelledOn(sub);
  if (!cancelled || !isAfterMailStart(START, cancelled, now.getTime())) {
    return null;
  }
  const user = await findRecipient(sub.userId);
  if (!user) return null;

  const memberships = await db
    .select({ organizationId: members.organizationId, role: members.role })
    .from(members)
    .where(eq(members.userId, user.id));
  const role = memberships.find(
    (m) => m.organizationId === sub.organizationId,
  )?.role;
  if (sub.organizationId && role !== "owner" && role !== "admin") return null;
  const orgIds = memberships.map((m) => m.organizationId);
  const rows = await db
    .select()
    .from(subscriptions)
    .where(
      or(
        eq(subscriptions.userId, user.id),
        orgIds.length
          ? inArray(subscriptions.organizationId, orgIds)
          : undefined,
      ),
    );
  if (rows.some(isContinuing)) return null;

  const stripe = isStripeBillingBrand(await accountBrand(db, user.id));
  const governing = await resolveActiveSubscription(
    db,
    sub.organizationId,
    user.id,
    { stripe },
  );
  if (governing?.id !== sub.id) return null;
  if (await isTestEmailRecipient(user.email, user.id, sub.organizationId)) {
    return null;
  }

  const end = await findPlanEnd(sub, stripe);
  const kind = end && duePlanEndNotice(sub, end, now);
  return kind ? { kind, sub, user, cancelled, endsAt: end.endsAt } : null;
}

type PlanEndNotice = NonNullable<Awaited<ReturnType<typeof findNotice>>>;

const isSame = (a: PlanEndNotice, b: PlanEndNotice | null) =>
  !!b &&
  a.kind === b.kind &&
  a.cancelled.getTime() === b.cancelled.getTime() &&
  a.endsAt.getTime() === b.endsAt.getTime() &&
  a.user.email === b.user.email;

/**
 * Tag afsendelsen. Rækkens id er udledt af opsigelsen, så primærnøglen afgør i
 * ét statement, hvem af to kørsler der sender, og hver opsigelse kun giver én
 * mail af hver slags. Kun et forsøg, der med sikkerhed ikke blev sendt, kan
 * tages igen.
 */
async function reserve(id: string, notice: PlanEndNotice, claimedAt: Date) {
  const claim = {
    to: notice.user.email,
    userId: notice.user.id,
    status: "sending",
    sentAt: claimedAt,
    errorMessage: null,
  };
  const [claimed] = await db
    .insert(emailDeliveryLogs)
    .values({
      id,
      ...claim,
      // Emnet er på modtagerens sprog og står i sent_emails.
      subject: "",
      templateType: TEMPLATE[notice.kind],
      metadata: { subscriptionId: notice.sub.id },
    })
    .onConflictDoUpdate({
      target: emailDeliveryLogs.id,
      set: claim,
      setWhere: or(
        eq(emailDeliveryLogs.status, "skipped"),
        and(
          eq(emailDeliveryLogs.status, "failed"),
          eq(emailDeliveryLogs.errorMessage, REJECTED),
        ),
      ),
    })
    .returning({ id: emailDeliveryLogs.id });
  return !!claimed;
}

async function finish(
  id: string,
  claimedAt: Date,
  set: Pick<
    typeof emailDeliveryLogs.$inferInsert,
    "status" | "errorMessage" | "messageId"
  >,
) {
  await db
    .update(emailDeliveryLogs)
    .set(set)
    .where(
      and(
        eq(emailDeliveryLogs.id, id),
        eq(emailDeliveryLogs.status, "sending"),
        eq(emailDeliveryLogs.sentAt, claimedAt),
      ),
    );
}

/**
 * Send abonnementets mail, hvis den skal have en. Når mailen er klar, tages
 * afsendelsen, og alt om modtageren og abonnementet læses igen: en genoptaget
 * plan, et nyt køb, en spærring eller en slukket kontakt undervejs stopper den.
 * Dør kørslen derefter, sendes den ikke igen.
 */
async function deliver(subscriptionId: string, now: Date): Promise<boolean> {
  const notice = await findNotice(subscriptionId, now);
  if (!notice) return false;
  const { kind, sub, user, cancelled } = notice;
  const id = noticeId(TEMPLATE[kind], `${sub.id}/${cancelled.getTime()}`);
  const claimedAt = new Date();
  let reserved = false;
  let handedOver = false;
  try {
    const messageId = await sendPlanEndEmail({
      kind,
      to: user.email,
      userName: user.name || user.email,
      userId: user.id,
      organizationId: sub.organizationId,
      endsAt: notice.endsAt,
      paidSeats: await paidSeatsAfterPlan(
        db,
        sub.organizationId,
        notice.endsAt,
      ),
      exportUrl: `${getAppUrl()}/dashboard/settings/data`,
      idempotencyKey: `${TEMPLATE[kind]}/${id}/${claimedAt.getTime()}`,
      handOver: async () => {
        reserved = await reserve(id, notice, claimedAt);
        if (!reserved) return false;
        handedOver = isSame(
          notice,
          await findNotice(subscriptionId, new Date()),
        );
        return handedOver;
      },
    });
    if (reserved) {
      await finish(
        id,
        claimedAt,
        handedOver ? { status: "sent", messageId } : { status: "skipped" },
      );
    }
    return handedOver;
  } catch (error) {
    if (reserved) {
      const nothingSent = !handedOver || error instanceof DeliveryRejected;
      await finish(id, claimedAt, {
        status: "failed",
        errorMessage: nothingSent ? REJECTED : OUTCOME_UNKNOWN,
      }).catch(() => {});
    }
    throw error;
  }
}

/**
 * Servicemails til opsagte kunder: ca. syv dage før perioden slutter, og når
 * den er slut (#1298). Kaldes dagligt af trial-reminder. Gør intet, og spørger
 * ikke databasen eller Alunta, før PLAN_END_NOTICE_FROM er sat.
 */
export async function deliverPlanEndNotices(
  now: Date,
  failures: CronFailure[],
): Promise<number> {
  const start = mailStart(START, now.getTime());
  if (!start || !isMailAvailable()) return 0;
  const since = new Date(
    Math.max(start.getTime(), now.getTime() - LOOKBACK_MS),
  );
  const candidates = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        isNotNull(subscriptions.canceledAt),
        gte(subscriptions.canceledAt, since),
        isNull(subscriptions.storeProvider),
        inArray(subscriptions.status, ["active", "canceled", "free"]),
        // Færdig: "er slut" er sendt for denne opsigelse
        notExists(
          db
            .select({ one: sql`1` })
            .from(emailDeliveryLogs)
            .where(
              and(
                eq(emailDeliveryLogs.templateType, TEMPLATE.ended),
                eq(emailDeliveryLogs.status, "sent"),
                sql`${emailDeliveryLogs.metadata}->>'subscriptionId' = ${subscriptions.id}::text`,
                gte(emailDeliveryLogs.sentAt, subscriptions.canceledAt),
              ),
            ),
        ),
      ),
    );

  let sent = 0;
  for (const { id } of candidates) {
    try {
      if (await deliver(id, now)) sent++;
    } catch (err) {
      console.error(`[plan-end-notice] Failed for subscription ${id}`);
      failures.push(cronFailure(id, err));
    }
  }
  return sent;
}
