import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { getBrandId } from "@/lib/brand-id";
import { db } from "@/lib/db";
import {
  emailDeliveryLogs,
  sentEmails,
  subscriptions,
  users,
} from "@/lib/db/schema";
import {
  MailOutcomeUnknownError,
  sendFirstPaymentEmail,
} from "@/lib/email/billing";
import { DeliveryRejected } from "@/lib/email/delivery-rejection";
import { notStoreManaged } from "@/lib/store-billing/persist";
import { excludeTestOrganization, excludeTestUsers } from "@/lib/test-accounts";
import {
  addDaysToDateStr,
  copenhagenDayStart,
  copenhagenDaysBetween,
  copenhagenToday,
} from "@/lib/time/copenhagen";
import { type CronFailure, cronFailure } from "@/lib/utils/sentry";
import {
  type FirstPayment,
  type NoFirstPayment,
  readFirstPayment,
} from "./first-payment";
import { mailStart } from "./mail-start";
import { noticeId } from "./trial-ending-notice";

const DAY_MS = 86_400_000;
const STAGES = ["first_payment_7d", "first_payment_1d"] as const;
type Stage = (typeof STAGES)[number];
/** Den neutrale mail om, at prøven slutter (drip-emails). */
const NEUTRAL = "drip_upgrade_reminder";
/** Sendt, måske sendt eller på vej: kunden skal ikke have den anden mail. */
const HELD = ["sending", "sent", "unknown"];

type Db = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Varsel ca. 7 dage og 1 dag før den første betaling hos Alunta, kun for
 * TimeTrack. Slukket uden FIRST_PAYMENT_NOTICE_FROM, og kun for prøver, der
 * begynder på eller efter datoen. Kan de ikke varsles, får de den neutrale
 * mail i stedet, se `remindOrNotify`.
 */
export function getsFirstPaymentNotice(
  sub: { aluntaSubscriptionId: string | null; trialStartsAt: Date | null },
  user: { brand: string },
  now: Date,
): boolean {
  const start = mailStart("FIRST_PAYMENT_NOTICE_FROM", now.getTime());
  return (
    start !== null &&
    getBrandId() === "timetrack" &&
    user.brand === "timetrack" &&
    sub.aluntaSubscriptionId !== null &&
    sub.trialStartsAt !== null &&
    sub.trialStartsAt.getTime() >= start.getTime()
  );
}

/**
 * Det første varsel gælder også en plan, der vælges, når der er 2-6 dage
 * tilbage. Dagen med 2 er den sidste, hvor den neutrale mail kan træde til, så
 * vi venter ikke på det sidste varsel.
 */
function stageFor(daysLeft: number): Stage | null {
  if (daysLeft >= 2 && daysLeft <= 7) return "first_payment_7d";
  return daysLeft === 1 ? "first_payment_1d" : null;
}

/**
 * Afgør afsendelsen med brugeren låst: varsel og neutral mail sendes af hvert
 * sit job kl. 9, og kun det ene må få lov.
 */
function decide<T>(userId: string, work: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for("no key update");
    return work(tx);
  });
}

/** Det varslede beløb, gemt i `email_delivery_logs.metadata`. */
type Amount = Pick<FirstPayment, "amountMinor" | "currency">;

/** Beløbet fra et tidligere varsel, eller null, hvis det ikke er gemt. */
function loggedAmount(metadata: unknown): Amount | null {
  const { amountMinor, currency } = (metadata ?? {}) as Partial<Amount>;
  return typeof amountMinor === "number" && typeof currency === "string"
    ? { amountMinor, currency }
    : null;
}

interface Recipient {
  userId: string;
  to: string;
  trialStartsAt: Date;
}

/**
 * Tag en afsendelse, før mailen sendes. Kun et forsøg, der sikkert ikke blev
 * sendt, kan tages igen; døde kørslen undervejs, sendes der ikke en ny.
 */
async function claim(
  tx: Db,
  id: string,
  templateType: Stage | typeof NEUTRAL,
  c: Recipient,
  now: Date,
  metadata: Amount | null = null,
): Promise<boolean> {
  const values = {
    to: c.to,
    userId: c.userId,
    status: "sending",
    sentAt: now,
    errorMessage: null,
    metadata,
  };
  const rows = await tx
    .insert(emailDeliveryLogs)
    // Emnet er på modtagerens sprog og står i sent_emails.
    .values({ id, ...values, subject: "", templateType })
    .onConflictDoUpdate({
      target: emailDeliveryLogs.id,
      set: values,
      setWhere: inArray(emailDeliveryLogs.status, ["failed", "skipped"]),
    })
    .returning({ id: emailDeliveryLogs.id });
  return rows.length > 0;
}

async function finish(
  id: string,
  status: "sent" | "skipped" | "failed" | "unknown",
  messageId?: string,
) {
  await db
    .update(emailDeliveryLogs)
    .set({ status, messageId: messageId ?? null })
    .where(eq(emailDeliveryLogs.id, id));
}

const neutralId = (c: Recipient) =>
  noticeId(NEUTRAL, `${c.userId}/${c.trialStartsAt.getTime()}`);

/** Den seneste status for brugerens varsler i prøven, der er eller kan være sendt. */
async function heldNotice(tx: Db, userId: string, since: Date) {
  const [row] = await tx
    .select({ status: emailDeliveryLogs.status })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.userId, userId),
        inArray(emailDeliveryLogs.templateType, [...STAGES]),
        inArray(emailDeliveryLogs.status, HELD),
        gte(emailDeliveryLogs.sentAt, since),
      ),
    )
    .orderBy(desc(emailDeliveryLogs.sentAt))
    .limit(1);
  return row?.status;
}

/**
 * Det seneste varsel, der er sendt i prøven, når det havde et andet beløb.
 * Et ukendt udfald tæller ikke: vi ved ikke, om kunden fik det. Er valutaen
 * skiftet, kan de to beløb ikke sammenlignes.
 */
async function changedSince(
  tx: Db,
  c: Recipient,
  payment: Amount,
): Promise<{ amountMinor: number; sentAt: Date } | null> {
  const [row] = await tx
    .select({
      sentAt: emailDeliveryLogs.sentAt,
      metadata: emailDeliveryLogs.metadata,
    })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.userId, c.userId),
        inArray(emailDeliveryLogs.templateType, [...STAGES]),
        eq(emailDeliveryLogs.status, "sent"),
        gte(emailDeliveryLogs.sentAt, c.trialStartsAt),
      ),
    )
    .orderBy(desc(emailDeliveryLogs.sentAt))
    .limit(1);
  const before = loggedAmount(row?.metadata);
  return row &&
    before &&
    before.currency === payment.currency &&
    before.amountMinor !== payment.amountMinor
    ? { amountMinor: before.amountMinor, sentAt: row.sentAt }
    : null;
}

/** Har brugeren fået den neutrale mail i prøven, eller et varsel i dag? */
async function alreadyTold(tx: Db, c: Recipient, now: Date): Promise<boolean> {
  const [reminder] = await tx
    .select({ id: sentEmails.id })
    .from(sentEmails)
    .where(
      and(
        eq(sentEmails.userId, c.userId),
        eq(sentEmails.emailType, NEUTRAL),
        gte(sentEmails.sentAt, c.trialStartsAt),
      ),
    )
    .limit(1);
  if (reminder) return true;
  const [claimed] = await tx
    .select({ id: emailDeliveryLogs.id })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.id, neutralId(c)),
        inArray(emailDeliveryLogs.status, HELD),
      ),
    );
  if (claimed) return true;
  const today = copenhagenDayStart(copenhagenToday(now));
  return (await heldNotice(tx, c.userId, today)) !== undefined;
}

/**
 * Kom det første varsel om samme betaling først dagen før det sidste? Er
 * beløbet ændret siden, skal kunden have det sidste alligevel.
 */
async function toldYesterday(key: string, payment: FirstPayment) {
  const [row] = await db
    .select({ metadata: emailDeliveryLogs.metadata })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.id, noticeId("first_payment_7d", key)),
        eq(emailDeliveryLogs.status, "sent"),
        gte(
          emailDeliveryLogs.sentAt,
          copenhagenDayStart(addDaysToDateStr(payment.date, -2)),
        ),
      ),
    );
  if (!row) return false;
  const before = loggedAmount(row.metadata);
  return (
    !before ||
    (before.amountMinor === payment.amountMinor &&
      before.currency === payment.currency)
  );
}

type Outcome =
  Stage | NoFirstPayment | "not_due" | "already_told" | "recipient_skipped";

export interface FirstPaymentRun {
  sent: number;
  notSent: number;
  failed: number;
  /** Antal pr. udfald: afsendte varsler og grunde til ikke at sende. */
  counts: Partial<Record<Outcome | "failed", number>>;
}

/** Kaldes af trial-reminder for alle og af `remindOrNotify` for én bruger. */
export async function sendFirstPaymentNotices(
  {
    now,
    start,
    subscriptionUrl,
    userId,
  }: { now: Date; start: Date; subscriptionUrl: string; userId?: string },
  errors: CronFailure[],
): Promise<FirstPaymentRun> {
  const run: FirstPaymentRun = { sent: 0, notSent: 0, failed: 0, counts: {} };
  if (getBrandId() !== "timetrack") return run;

  // Et bredt vindue: datoen afgøres af Alunta, ikke af vores kopi. Prøvens
  // sidste dag står som midnat UTC og er derfor passeret, når jobbet kører.
  const candidates = await db
    .select({
      subId: subscriptions.id,
      aluntaSubscriptionId: subscriptions.aluntaSubscriptionId,
      trialStartsAt: subscriptions.trialStartsAt,
      organizationId: subscriptions.organizationId,
      userId: users.id,
      userName: users.name,
      to: users.email,
    })
    .from(subscriptions)
    .innerJoin(users, eq(subscriptions.userId, users.id))
    .where(
      and(
        userId ? eq(users.id, userId) : undefined,
        isNotNull(subscriptions.aluntaSubscriptionId),
        inArray(subscriptions.status, ["trialing", "active"]),
        sql`${subscriptions.cancelAtPeriodEnd} is not true`,
        gte(subscriptions.trialStartsAt, start),
        gte(subscriptions.trialEndsAt, new Date(now.getTime() - 2 * DAY_MS)),
        lte(subscriptions.trialEndsAt, new Date(now.getTime() + 8 * DAY_MS)),
        eq(users.brand, "timetrack"),
        sql`${users.isDemo} is not true`,
        notStoreManaged(),
        excludeTestUsers(),
        excludeTestOrganization(subscriptions.organizationId),
      ),
    );

  for (const c of candidates) {
    if (!c.aluntaSubscriptionId || !c.trialStartsAt) continue;
    let outcome: Outcome | "failed";
    try {
      outcome = await notify(
        {
          ...c,
          aluntaSubscriptionId: c.aluntaSubscriptionId,
          trialStartsAt: c.trialStartsAt,
        },
        now,
        subscriptionUrl,
      );
    } catch (err) {
      console.error("[first-payment] Notice failed");
      errors.push(cronFailure(c.subId, err, "first_payment"));
      outcome = "failed";
    }
    run.counts[outcome] = (run.counts[outcome] ?? 0) + 1;
    if (outcome === "failed") run.failed++;
    else if (outcome === "first_payment_7d" || outcome === "first_payment_1d")
      run.sent++;
    else run.notSent++;
  }
  return run;
}

async function notify(
  c: {
    subId: string;
    aluntaSubscriptionId: string;
    trialStartsAt: Date;
    organizationId: string | null;
    userId: string;
    userName: string | null;
    to: string;
  },
  now: Date,
  subscriptionUrl: string,
): Promise<Outcome> {
  if (await alreadyTold(db, c, now)) return "already_told";

  const payment: FirstPayment | NoFirstPayment = await readFirstPayment(
    c.aluntaSubscriptionId,
  );
  if (typeof payment === "string") return payment;
  const stage = stageFor(
    copenhagenDaysBetween(now, copenhagenDayStart(payment.date)),
  );
  if (!stage) return "not_due";

  // Datoen er med i nøglen: flyttes betalingen, varsles den nye dato.
  const key = `${c.aluntaSubscriptionId}/${payment.date}`;
  const id = noticeId(stage, key);
  if (stage === "first_payment_1d" && (await toldYesterday(key, payment)))
    return "already_told";
  const { amountMinor, currency } = payment;
  let previous: Awaited<ReturnType<typeof changedSince>> = null;
  const claimed = await decide(c.userId, async (tx) => {
    if (await alreadyTold(tx, c, now)) return false;
    previous = await changedSince(tx, c, payment);
    return claim(tx, id, stage, c, now, { amountMinor, currency });
  });
  if (!claimed) return "already_told";

  try {
    const delivered = await sendFirstPaymentEmail({
      to: c.to,
      userName: c.userName || "bruger",
      userId: c.userId,
      organizationId: c.organizationId,
      payment,
      previous,
      stage,
      subscriptionUrl,
      idempotencyKey: `${stage}/${key}`,
    });
    await finish(id, delivered ? "sent" : "skipped", delivered?.messageId);
    return delivered ? stage : "recipient_skipped";
  } catch (err) {
    await finish(
      id,
      err instanceof MailOutcomeUnknownError ? "unknown" : "failed",
    );
    throw err;
  }
}

/**
 * Den neutrale mail for en prøve, varslet dækker. Varslet prøves først her, så
 * rækkefølgen af de to job er ligegyldig. Kom det ikke af sted, og er der ikke
 * sendt et tidligere i prøven, sendes den neutrale, og så får kunden heller
 * ikke et varsel senere i prøven. Har Alunta lige svaret, at abonnementet er
 * opsagt, sendes ingen af dem: der kommer ingen betaling.
 */
export async function remindOrNotify(
  c: Recipient & { aluntaSubscriptionId: string },
  now: Date,
  subscriptionUrl: string,
  sendReminder: () => Promise<unknown>,
): Promise<"notified" | "reminded" | null> {
  const start = mailStart("FIRST_PAYMENT_NOTICE_FROM", now.getTime());
  if (start) {
    // Fejl og grunde til ikke at sende tælles af trial-reminder.
    const run = await sendFirstPaymentNotices(
      { now, start, subscriptionUrl, userId: c.userId },
      [],
    );
    if (run.sent > 0) return "notified";
    if (run.counts.cancelled) return null;
  }

  const id = neutralId(c);
  let maybeSent = false;
  const take = () =>
    decide(c.userId, async (tx) => {
      const notice = await heldNotice(tx, c.userId, c.trialStartsAt);
      if (notice) return notice;
      // Et ukendt udfald tages igen dagen efter, som uden varslet.
      const unknown = await tx
        .update(emailDeliveryLogs)
        .set({ status: "failed" })
        .where(
          and(
            eq(emailDeliveryLogs.id, id),
            eq(emailDeliveryLogs.status, "unknown"),
          ),
        )
        .returning({ id: emailDeliveryLogs.id });
      maybeSent = unknown.length > 0;
      return (await claim(tx, id, NEUTRAL, c, now)) ? null : "sent";
    });
  // Er trial-reminder midt i et varsel, afgør udfaldet det.
  let held = await take();
  for (let i = 0; held === "sending" && i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    held = await take();
  }
  if (held) return null;

  // Et forsøg med ukendt udfald standser varslet, før Alunta bliver spurgt, så
  // en opsigelse siden da ses først her. Svarer Alunta ikke, sendes den.
  if (start && maybeSent) {
    const payment = await readFirstPayment(c.aluntaSubscriptionId).catch(
      () => null,
    );
    if (payment === "cancelled") {
      await finish(id, "unknown");
      return null;
    }
  }

  try {
    await sendReminder();
    await finish(id, "sent");
    return "reminded";
  } catch (err) {
    const notSent = err instanceof DeliveryRejected && !maybeSent;
    await finish(id, notSent ? "failed" : "unknown");
    throw err;
  }
}
