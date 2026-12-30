import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { getBrandId } from "@/lib/brand-id";
import { db } from "@/lib/db";
import {
  emailDeliveryLogs,
  emailPreferences,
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
  type PaymentReading,
  readFirstPayment,
  trialEndedBefore,
} from "./first-payment";
import { mailStart } from "./mail-start";
import { noticeId } from "./trial-ending-notice";

const DAY_MS = 86_400_000;
const STAGES = ["first_payment_7d", "first_payment_1d"] as const;
type Stage = (typeof STAGES)[number];
/** Den neutrale mail om, at prøven slutter (drip-emails). */
const NEUTRAL = "drip_upgrade_reminder";
/** Husker, at en manglende besked er meldt, så den kun meldes én gang. */
const REPORTED = "first_payment_missed";
/** Så mange dage efter prøven kan en manglende besked meldes. */
const REPORT_DAYS = 3;
/** Et forsøg uden udfald efter så lang tid tilhører en kørsel, der er død. */
const STALE_MS = 15 * 60_000;
/**
 * Cron venter i 5 minutter. Efter 3,5 minut begyndes der ikke på flere kunder,
 * og opslagene for én kunde må tage 45 sekunder i alt, også med genforsøg.
 */
const MAX_RUN_MS = 3.5 * 60_000;
/** Meldingen kører først og må tage så meget af kørslens tid. */
export const MAX_REPORT_MS = 60_000;
const MAX_LOOKUP_MS = 45_000;

/** Er kørslens tid brugt? Resten tages af næste kørsel. */
export type OutOfTime = () => boolean;
export function startTimeLimit(ms = MAX_RUN_MS): OutOfTime {
  const end = performance.now() + ms;
  return () => performance.now() >= end;
}

/**
 * Et afbrudt forsøg, der kan sendes igen uden dobbelt mail: Resend husker
 * nøglen i 24 timer, og samme dag er indholdet det samme.
 */
const interrupted = (now: Date) =>
  and(
    eq(emailDeliveryLogs.status, "sending"),
    lt(emailDeliveryLogs.sentAt, new Date(now.getTime() - STALE_MS)),
    gte(emailDeliveryLogs.sentAt, copenhagenDayStart(copenhagenToday(now))),
  );

/** Sendt, måske sendt eller på vej: kunden skal ikke have den anden mail. */
const started = () =>
  inArray(emailDeliveryLogs.status, ["sending", "sent", "unknown"]);

/** Som `started`, men et afbrudt forsøg må tages igen af samme slags mail. */
const held = (now: Date) => and(started(), not(interrupted(now) as SQL));

/** Opslaget kan ikke afbrydes, men det læser kun, så vi venter bare ikke. */
function withinLimit<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("Alunta answered too slowly")),
      MAX_LOOKUP_MS,
    );
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Alunta svarede ikke, så vi ved ikke, om der kommer en betaling. */
class LookupFailed extends Error {}

const lookUp = (subscriptionUuid: string, now: Date) =>
  withinLimit(readFirstPayment(subscriptionUuid, copenhagenToday(now))).catch(
    (err: unknown) => {
      throw new LookupFailed(err instanceof Error ? err.message : String(err));
    },
  );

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
 * Dagene tælles til dagen efter prøven, også når kortet først trækkes senere:
 * efter prøven kan en opsigelse ikke stoppe betalingen. Det første varsel
 * gælder også en plan, der vælges, når der er 2-6 dage tilbage. Dagen med 2 er
 * den sidste, hvor den neutrale mail kan træde til, så vi venter ikke på det
 * sidste varsel.
 */
function stageFor(trialEnd: string, now: Date): Stage | null {
  const daysLeft = copenhagenDaysBetween(now, copenhagenDayStart(trialEnd)) + 1;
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
 * Tag en afsendelse, før mailen sendes. Et forsøg, der sikkert ikke blev
 * sendt, kan tages igen. Døde kørslen undervejs, kan det kun samme dag. Giver
 * kravets tidspunkt, eller null, når en anden har det.
 */
async function claim(
  tx: Db,
  id: string,
  templateType: Stage | typeof NEUTRAL,
  c: Recipient,
  now: Date,
  metadata: Amount | null = null,
): Promise<Date | null> {
  // Ikke kørslens start: den kan ligge langt tilbage, når der er mange kunder.
  const claimedAt = new Date();
  const values = {
    to: c.to,
    userId: c.userId,
    status: "sending",
    sentAt: claimedAt,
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
      setWhere: or(
        inArray(emailDeliveryLogs.status, ["failed", "skipped"]),
        interrupted(now),
      ),
    })
    .returning({ id: emailDeliveryLogs.id });
  return rows.length > 0 ? claimedAt : null;
}

/** Skriv udfaldet, kun hvis kravet stadig er dette forsøgs. */
async function finish(
  id: string,
  claimedAt: Date,
  status: "sent" | "skipped" | "failed" | "unknown",
  messageId?: string,
) {
  await db
    .update(emailDeliveryLogs)
    .set({ status, messageId: messageId ?? null })
    .where(
      and(
        eq(emailDeliveryLogs.id, id),
        eq(emailDeliveryLogs.status, "sending"),
        eq(emailDeliveryLogs.sentAt, claimedAt),
      ),
    );
}

async function statusOf(tx: Db, id: string) {
  const [row] = await tx
    .select({ status: emailDeliveryLogs.status })
    .from(emailDeliveryLogs)
    .where(eq(emailDeliveryLogs.id, id));
  return row?.status;
}

const neutralId = (c: Recipient) =>
  noticeId(NEUTRAL, `${c.userId}/${c.trialStartsAt.getTime()}`);

const neutralKey = (c: Recipient, now: Date) =>
  `${NEUTRAL}/${c.userId}/${c.trialStartsAt.getTime()}/${copenhagenToday(now)}`;

/** Husk, at kunden mangler besked, så `retryFirstPaymentMails` prøver igen. */
async function markWaiting(c: Recipient, now: Date) {
  const values = { status: "failed", sentAt: now };
  await db
    .insert(emailDeliveryLogs)
    .values({
      id: neutralId(c),
      to: c.to,
      userId: c.userId,
      subject: "",
      templateType: NEUTRAL,
      ...values,
    })
    .onConflictDoUpdate({
      target: emailDeliveryLogs.id,
      set: values,
      setWhere: inArray(emailDeliveryLogs.status, ["failed", "skipped"]),
    });
}

/**
 * Den seneste status for brugerens varsler, der er eller kan være sendt. Et
 * afbrudt forsøg er "unknown": der kommer intet udfald at vente på.
 */
async function heldNotice(
  tx: Db,
  userId: string,
  since: Date,
  now: Date,
  state: SQL | undefined = held(now),
) {
  const [row] = await tx
    .select({
      status: emailDeliveryLogs.status,
      sentAt: emailDeliveryLogs.sentAt,
    })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.userId, userId),
        inArray(emailDeliveryLogs.templateType, [...STAGES]),
        state,
        gte(emailDeliveryLogs.sentAt, since),
      ),
    )
    .orderBy(desc(emailDeliveryLogs.sentAt))
    .limit(1);
  if (!row) return undefined;
  const dead = row.sentAt.getTime() < now.getTime() - STALE_MS;
  return row.status === "sending" && dead ? "unknown" : row.status;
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

/** Er et varsel sendt, måske sendt eller på vej i prøven? */
export const hasFirstPaymentNotice = async (
  userId: string,
  since: Date,
  now: Date,
) => (await heldNotice(db, userId, since, now, started())) !== undefined;

/** Er den neutrale mail med sikkerhed sendt i prøven? */
async function gotReminder(tx: Db, userId: string, since: Date) {
  const [reminder] = await tx
    .select({ id: sentEmails.id })
    .from(sentEmails)
    .where(
      and(
        eq(sentEmails.userId, userId),
        eq(sentEmails.emailType, NEUTRAL),
        gte(sentEmails.sentAt, since),
      ),
    )
    .limit(1);
  return reminder !== undefined;
}

/**
 * Har brugeren fået den neutrale mail i prøven, eller et varsel i dag? Kun den
 * neutrale selv må tages igen efter et afbrudt forsøg (`held`).
 */
async function alreadyTold(
  tx: Db,
  c: Recipient,
  now: Date,
  neutral: SQL | undefined = started(),
): Promise<boolean> {
  if (await gotReminder(tx, c.userId, c.trialStartsAt)) return true;
  const [claimed] = await tx
    .select({ id: emailDeliveryLogs.id })
    .from(emailDeliveryLogs)
    .where(and(eq(emailDeliveryLogs.id, neutralId(c)), neutral));
  if (claimed) return true;
  const today = copenhagenDayStart(copenhagenToday(now));
  return (await heldNotice(tx, c.userId, today, now)) !== undefined;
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
          copenhagenDayStart(addDaysToDateStr(payment.trialEnd, -1)),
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
  counts: Partial<
    Record<Outcome | "failed" | "lookup_failed" | "not_reached", number>
  >;
  /** Aluntas svar for den sidste kunde. Mangler, når der ikke blev spurgt. */
  reading?: PaymentReading;
}
/** Svaret skal også bruges, når mailen bagefter fejler. */
type Asked = Pick<FirstPaymentRun, "reading">;

/** Prøver med en plan, varslet dækker. */
const covered = (start: Date) =>
  and(
    inArray(subscriptions.status, ["trialing", "active"]),
    sql`${subscriptions.cancelAtPeriodEnd} is not true`,
    chosenPlan(start),
  );

/** Også dem, der er opsagt, eller hvis kort er afvist. */
const chosenPlan = (start: Date) =>
  and(
    isNotNull(subscriptions.aluntaSubscriptionId),
    gte(subscriptions.trialStartsAt, start),
    eq(users.brand, "timetrack"),
    sql`${users.isDemo} is not true`,
    notStoreManaged(),
    excludeTestUsers(),
    excludeTestOrganization(subscriptions.organizationId),
  );

/**
 * Kaldes af trial-reminder for alle og af `remindOrNotify` for én bruger. Dem,
 * kørslen ikke når, tages af timekørslen, se `retryFirstPaymentMails`.
 */
export async function sendFirstPaymentNotices(
  {
    now,
    start,
    subscriptionUrl,
    userId,
    outOfTime = () => false,
  }: {
    now: Date;
    start: Date;
    subscriptionUrl: string;
    userId?: string;
    outOfTime?: OutOfTime;
  },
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
      trialEndsAt: subscriptions.trialEndsAt,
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
        covered(start),
        gte(subscriptions.trialEndsAt, new Date(now.getTime() - 2 * DAY_MS)),
        lte(subscriptions.trialEndsAt, new Date(now.getTime() + 8 * DAY_MS)),
      ),
    )
    .orderBy(subscriptions.trialEndsAt);

  for (const c of candidates) {
    const { aluntaSubscriptionId, trialStartsAt } = c;
    if (!aluntaSubscriptionId || !trialStartsAt) continue;
    const customer = { ...c, aluntaSubscriptionId, trialStartsAt };
    let outcome: Outcome | "failed" | "lookup_failed" | "not_reached";
    const asked: Asked = {};
    if (outOfTime()) outcome = "not_reached";
    else
      try {
        outcome = await notify(customer, now, subscriptionUrl, asked);
      } catch (err) {
        console.error("[first-payment] Notice failed");
        errors.push(cronFailure(c.subId, err, "first_payment"));
        outcome = err instanceof LookupFailed ? "lookup_failed" : "failed";
      }
    if (outcome === "lookup_failed" || outcome === "not_reached") {
      try {
        await markWaiting(customer, now);
      } catch (error) {
        errors.push(cronFailure(c.subId, error, "first_payment"));
      }
    }
    const { reading } = asked;
    run.reading = reading;
    // Uden en besked fra Alunta om flytningen står den gamle dato hos os, og
    // så kan kunden nå betalingen uden varsel. Meldes af morgenens kørsel.
    if (
      !userId &&
      reading?.trialEnd &&
      reading.payment !== "cancelled" &&
      reading.trialEnd !== copenhagenToday(c.trialEndsAt)
    ) {
      run.failed++;
      errors.push(
        cronFailure(
          c.subId,
          new Error("The trial ends on another day at Alunta"),
          "first_payment_moved",
        ),
      );
    }
    // Kunden har fået beløb og dato, men nu er de usikre, fx efter et køb af
    // ekstra pladser. Der kommer ingen mail, der retter det.
    if (
      !userId &&
      typeof reading?.payment === "string" &&
      reading.payment !== "cancelled" &&
      copenhagenToday(now) <= copenhagenToday(c.trialEndsAt)
    ) {
      try {
        if (await hasFirstPaymentNotice(c.userId, trialStartsAt, now)) {
          run.failed++;
          errors.push(
            cronFailure(
              c.subId,
              new Error(`Told about a payment that is now ${reading.payment}`),
              "first_payment_unclear",
            ),
          );
        }
      } catch (error) {
        errors.push(cronFailure(c.subId, error, "first_payment"));
      }
    }
    run.counts[outcome] = (run.counts[outcome] ?? 0) + 1;
    if (outcome === "failed" || outcome === "lookup_failed") run.failed++;
    else if (outcome === "first_payment_7d" || outcome === "first_payment_1d")
      run.sent++;
    else run.notSent++;
  }
  if (run.counts.not_reached) {
    run.failed++;
    errors.push(
      cronFailure(
        undefined,
        new Error("The run stopped before all customers were checked"),
        "first_payment",
      ),
    );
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
  asked: Asked,
): Promise<Outcome> {
  if (await alreadyTold(db, c, now)) return "already_told";

  const reading = await lookUp(c.aluntaSubscriptionId, now);
  asked.reading = reading;
  const { payment } = reading;
  if (typeof payment === "string") return payment;
  const stage = stageFor(payment.trialEnd, now);
  if (!stage) return "not_due";

  // Datoen er med i nøglen: flyttes betalingen, varsles den nye dato.
  const key = `${c.aluntaSubscriptionId}/${payment.date}`;
  const id = noticeId(stage, key);
  if (stage === "first_payment_1d" && (await toldYesterday(key, payment)))
    return "already_told";
  const { amountMinor, currency } = payment;
  let previous: Awaited<ReturnType<typeof changedSince>> = null;
  let retaken = false;
  const claimed = await decide(c.userId, async (tx) => {
    if (await alreadyTold(tx, c, now)) return null;
    previous = await changedSince(tx, c, payment);
    retaken = (await statusOf(tx, id)) === "sending";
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
    await finish(
      id,
      claimed,
      delivered ? "sent" : "skipped",
      delivered?.messageId,
    );
    return delivered ? stage : "recipient_skipped";
  } catch (err) {
    const unknown = err instanceof MailOutcomeUnknownError;
    // Et afbrudt forsøg kan være sendt, selv om det bliver afvist nu. Så bliver
    // det stående som afbrudt, og kun samme mail prøves igen.
    if (unknown || !retaken)
      await finish(id, claimed, unknown ? "unknown" : "failed");
    throw err;
  }
}

/**
 * Den neutrale mail for en prøve, varslet dækker. Varslet prøves først her, så
 * rækkefølgen af de to job er ligegyldig. Kom det ikke af sted, og er der ikke
 * sendt et tidligere i prøven, sendes den neutrale, og så får kunden heller
 * ikke et varsel senere i prøven. Har Alunta lige svaret, at abonnementet er
 * opsagt, sendes ingen af dem: der kommer ingen betaling. Svarer Alunta ikke,
 * kan kunden være opsagt, så begge venter til næste kørsel. Den neutrale har
 * datoen fra Alunta. Bekræfter Alunta ikke, at prøven løber, sendes den ikke,
 * og `reportMissedNotices` melder kunden.
 */
export async function remindOrNotify(
  c: Recipient & { aluntaSubscriptionId: string },
  now: Date,
  subscriptionUrl: string,
  sendReminder: (endsAt: Date, idempotencyKey: string) => Promise<unknown>,
  errors: CronFailure[],
  outOfTime: OutOfTime = () => false,
): Promise<"notified" | "reminded" | "skipped" | "waiting" | null> {
  const start = mailStart("FIRST_PAYMENT_NOTICE_FROM", now.getTime());
  if (!start) return null;
  if (outOfTime()) {
    await markWaiting(c, now);
    return "waiting";
  }
  const run = await sendFirstPaymentNotices(
    { now, start, subscriptionUrl, userId: c.userId },
    errors,
  );
  if (run.sent > 0) return "notified";
  if (run.counts.lookup_failed)
    return (await heldNotice(db, c.userId, c.trialStartsAt, now))
      ? null
      : "waiting";

  const id = neutralId(c);
  const notice = (tx: Db) =>
    heldNotice(tx, c.userId, c.trialStartsAt, now, started());
  // Er trial-reminder midt i et varsel, afgør udfaldet det.
  const settled = async <T>(read: () => Promise<T>) => {
    let status = await read();
    for (let i = 0; status === "sending" && i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      status = await read();
    }
    return status;
  };

  // Et varsel på vej, et afbrudt forsøg eller et ukendt udfald standser
  // varslet, før Alunta bliver spurgt, så svaret mangler her. Der spørges, før
  // mailen tages: dør kørslen imens, er intet låst, og næste kørsel prøver
  // igen.
  let { reading } = run;
  if (!reading) {
    if (await settled(() => notice(db))) return null;
    const [done] = await db
      .select({ id: emailDeliveryLogs.id })
      .from(emailDeliveryLogs)
      .where(
        and(
          eq(emailDeliveryLogs.id, id),
          held(now),
          not(eq(emailDeliveryLogs.status, "unknown")),
        ),
      );
    if (done) return null;
    reading = await lookUp(c.aluntaSubscriptionId, now);
  }
  if (reading.payment === "cancelled" || !reading.trialEnd) return null;
  const endsAt = new Date(reading.trialEnd);
  if (!isReminderDue(endsAt, now)) return null;

  let maybeSent = false;
  const take = () =>
    decide(c.userId, async (tx) => {
      const other = await notice(tx);
      if (other) return other;
      const before = await statusOf(tx, id);
      maybeSent = before === "unknown" || before === "sending";
      // Et ukendt udfald tages igen dagen efter, som uden varslet.
      if (before === "unknown") {
        await tx
          .update(emailDeliveryLogs)
          .set({ status: "failed" })
          .where(eq(emailDeliveryLogs.id, id));
      }
      return claim(tx, id, NEUTRAL, c, now);
    });
  const claimed = await settled(take);
  if (!(claimed instanceof Date)) return null;

  try {
    const result = await sendReminder(endsAt, neutralKey(c, now));
    // Er adressen spærret, springes mailen over uden en fejl.
    const { skipped } = (result ?? {}) as { skipped?: boolean };
    await finish(id, claimed, skipped ? "skipped" : "sent");
    return skipped ? "skipped" : "reminded";
  } catch (err) {
    // Som et varsel: et tidligere forsøg kan være sendt, selv om det bliver
    // afvist nu. Så bliver det stående som afbrudt og prøves igen samme dag.
    const rejected = err instanceof DeliveryRejected;
    if (!rejected || !maybeSent)
      await finish(id, claimed, rejected ? "failed" : "unknown");
    throw err;
  }
}

/** Mails om den første betaling, der ikke er kommet af sted. */
const pending = (now: Date) =>
  and(
    inArray(emailDeliveryLogs.templateType, [...STAGES, NEUTRAL]),
    or(eq(emailDeliveryLogs.status, "failed"), interrupted(now)),
  );

/**
 * Hver time uden for morgenens kørsel (kl. 8 og 10-19): prøv dagens mails
 * igen, når Alunta ikke svarede, mailen blev afvist, eller kørslen døde. Uden
 * dette var den sidste dag før betalingen kun ét forsøg. Den dag er alle med,
 * også dem kørslen ikke nåede, så det sidste varsel sendes normalt kl. 8.
 */
export async function retryFirstPaymentMails(
  now: Date,
  subscriptionUrl: string,
  sendReminder: (
    user: { id: string; name: string; email: string },
    endsAt: Date,
    idempotencyKey: string,
  ) => Promise<unknown>,
  errors: CronFailure[],
  outOfTime: OutOfTime,
): Promise<number> {
  const start = mailStart("FIRST_PAYMENT_NOTICE_FROM", now.getTime());
  if (!start) return 0;
  const day = copenhagenToday(now);
  const today = copenhagenDayStart(day);
  const rows = await db
    .select({
      user: users,
      sub: subscriptions,
      wantsReminder: sql<boolean>`${emailPreferences.dripEmails} is not false`,
    })
    .from(subscriptions)
    .innerJoin(users, eq(subscriptions.userId, users.id))
    .leftJoin(emailPreferences, eq(emailPreferences.userId, users.id))
    .where(
      or(
        inArray(
          users.id,
          db
            .select({ id: emailDeliveryLogs.userId })
            .from(emailDeliveryLogs)
            .where(and(pending(now), gte(emailDeliveryLogs.sentAt, today))),
        ),
        and(
          covered(start),
          gte(subscriptions.trialEndsAt, today),
          lt(
            subscriptions.trialEndsAt,
            copenhagenDayStart(addDaysToDateStr(day, 1)),
          ),
        ),
      ),
    )
    .orderBy(subscriptions.trialEndsAt);

  let sent = 0;
  for (const { user, sub, wantsReminder } of rows) {
    // Resten venter stadig og tages af næste timekørsel.
    if (outOfTime()) {
      errors.push(
        cronFailure(
          undefined,
          new Error("The run stopped before all customers were checked"),
          "first_payment",
        ),
      );
      break;
    }
    const { aluntaSubscriptionId, trialStartsAt, trialEndsAt } = sub;
    if (!aluntaSubscriptionId || !trialStartsAt) continue;
    if (!getsFirstPaymentNotice(sub, user, now)) continue;
    const c = {
      userId: user.id,
      to: user.email,
      trialStartsAt,
      aluntaSubscriptionId,
    };
    try {
      const run = await sendFirstPaymentNotices(
        { now, start, subscriptionUrl, userId: user.id },
        errors,
      );
      sent += run.sent;
      if (run.failed > 0 || run.sent > 0) continue;
      // Samme fravalg og vindue som i drip-emails. En ventende velkomstmail,
      // win-back og en neutral fra en tidligere prøve ses der ikke efter her.
      if (
        wantsReminder &&
        user.emailVerified &&
        run.notSent > 0 &&
        !run.counts.cancelled &&
        sub.isTrial &&
        isReminderDue(trialEndsAt, now) &&
        !(await alreadyTold(db, c, now, held(now)))
      ) {
        const outcome = await remindOrNotify(
          c,
          now,
          subscriptionUrl,
          (endsAt, key) => sendReminder(user, endsAt, key),
          errors,
        );
        // Alunta svarede først, men ikke ved opslaget lige før mailen.
        if (outcome === "waiting") continue;
        if (outcome === "reminded" || outcome === "notified") sent++;
      }
      // Alunta har svaret, så kunden venter ikke længere.
      await db
        .update(emailDeliveryLogs)
        .set({ status: "skipped" })
        .where(
          and(
            eq(emailDeliveryLogs.id, neutralId(c)),
            eq(emailDeliveryLogs.status, "failed"),
          ),
        );
    } catch (err) {
      console.error("[first-payment] Retry failed");
      errors.push(cronFailure(sub.id, err, "first_payment"));
    }
  }
  return sent;
}

/** Den neutrale mail kan komme, når der er højst fem hele dage tilbage. */
export function isReminderDue(trialEndsAt: Date, now: Date): boolean {
  const daysLeft = Math.floor((trialEndsAt.getTime() - now.getTime()) / DAY_MS);
  return daysLeft >= 0 && daysLeft <= 5;
}

/**
 * Efter prøven: meld dem, der ikke fik nogen mail i prøven, og dem, hvis sidste
 * mail fejlede, blev afbrudt eller har ukendt udfald. Så kan de få besked i
 * hånden. Én fejl pr. kunde, også når kortet er afvist, eller kunden opsagde
 * efter betalingen. Har kunden fravalgt den neutrale og intet fået, meldes kun
 * et forsøg, der ikke lykkedes. Svarer Alunta ikke, eller udebliver en kørsel,
 * prøves der igen dagen efter.
 */
export async function reportMissedNotices(
  now: Date,
  errors: CronFailure[],
  outOfTime: OutOfTime,
): Promise<{ missed: number; failed: number }> {
  const result = { missed: 0, failed: 0 };
  const start = mailStart("FIRST_PAYMENT_NOTICE_FROM", now.getTime());
  if (!start || getBrandId() !== "timetrack") return result;
  const day = copenhagenToday(now);
  const rows = await db
    .select({
      subId: subscriptions.id,
      aluntaSubscriptionId: subscriptions.aluntaSubscriptionId,
      trialStartsAt: subscriptions.trialStartsAt,
      trialEndsAt: subscriptions.trialEndsAt,
      userId: users.id,
      to: users.email,
      wantsReminder: sql<boolean>`${users.emailVerified} and ${emailPreferences.dripEmails} is not false`,
    })
    .from(subscriptions)
    .innerJoin(users, eq(subscriptions.userId, users.id))
    .leftJoin(emailPreferences, eq(emailPreferences.userId, users.id))
    .where(
      and(
        chosenPlan(start),
        gte(
          subscriptions.trialEndsAt,
          copenhagenDayStart(addDaysToDateStr(day, -REPORT_DAYS)),
        ),
        lt(subscriptions.trialEndsAt, copenhagenDayStart(day)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(emailDeliveryLogs)
            .where(
              and(
                eq(emailDeliveryLogs.userId, users.id),
                eq(emailDeliveryLogs.templateType, REPORTED),
                gte(emailDeliveryLogs.sentAt, subscriptions.trialStartsAt),
              ),
            ),
        ),
      ),
    )
    .orderBy(subscriptions.trialEndsAt);
  for (const { aluntaSubscriptionId, trialStartsAt, ...row } of rows) {
    if (!aluntaSubscriptionId || !trialStartsAt) continue;
    // Nås de ikke, er de stadig i vinduet i morgen. Den sidste dag meldes de
    // uden opslag, så langsomme svar aldrig skjuler en kunde.
    if (outOfTime() && !isLastChance(row.trialEndsAt, day)) {
      result.failed++;
      errors.push(
        cronFailure(
          undefined,
          new Error("The run stopped before all customers were checked"),
          "first_payment_report",
        ),
      );
      break;
    }
    try {
      const c = { ...row, aluntaSubscriptionId, trialStartsAt };
      if (!(await isMissed(c, day, outOfTime)) || !(await markReported(c)))
        continue;
      result.missed++;
      errors.push(
        cronFailure(
          row.subId,
          new Error("The last email before the first payment was not sent"),
          REPORTED,
        ),
      );
    } catch (err) {
      result.failed++;
      errors.push(cronFailure(row.subId, err, "first_payment_report"));
    }
  }
  return result;
}

/** I morgen er prøven for gammel til at blive meldt. */
const isLastChance = (trialEndsAt: Date, day: string) =>
  copenhagenToday(trialEndsAt) <= addDaysToDateStr(day, -REPORT_DAYS);

/** Fik kunden ikke den besked, der skulle komme før den første betaling? */
async function isMissed(
  c: Recipient & {
    aluntaSubscriptionId: string;
    trialEndsAt: Date;
    wantsReminder: boolean;
  },
  day: string,
  outOfTime: OutOfTime,
): Promise<boolean> {
  const lastDay = copenhagenToday(c.trialEndsAt);
  const lastMorning = copenhagenDayStart(lastDay);
  const mails = await db
    .select({
      status: emailDeliveryLogs.status,
      sentAt: emailDeliveryLogs.sentAt,
      type: emailDeliveryLogs.templateType,
    })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.userId, c.userId),
        inArray(emailDeliveryLogs.templateType, [...STAGES, NEUTRAL]),
        gte(emailDeliveryLogs.sentAt, c.trialStartsAt),
      ),
    )
    .orderBy(emailDeliveryLogs.sentAt);
  const sent = mails.findLast(({ status }) => status === "sent");
  // En neutral er også "skipped", når Alunta har svaret, og kunden ikke
  // længere venter på den.
  const lost = mails.filter(
    ({ status, type }) =>
      status !== "sent" && (status !== "skipped" || type !== NEUTRAL),
  );
  const missed = sent
    ? lost.some((m) => m.sentAt >= lastMorning && m.sentAt > sent.sentAt)
    : c.wantsReminder ||
      lost.some((m) => m.type !== NEUTRAL || m.sentAt >= lastMorning);
  if (!missed) return false;
  // Den neutrale kan være sendt, før planen blev valgt.
  if (await gotReminder(db, c.userId, c.trialStartsAt)) return false;
  // Sidste mulighed: så hellere melde en kunde for meget.
  const lastChance = isLastChance(c.trialEndsAt, day);
  if (lastChance && outOfTime()) return true;
  try {
    // Aluntas prøvedato gemmes som midnat UTC; en prøve herfra har klokkeslæt.
    const shownBefore = c.trialEndsAt.getTime() % DAY_MS === 0;
    return await withinLimit(
      trialEndedBefore(c.aluntaSubscriptionId, day, lastDay, shownBefore),
    );
  } catch (err) {
    if (lastChance) return true;
    throw err;
  }
}

/** Kun den første kørsel, der når hertil, melder kunden. */
async function markReported(c: Recipient): Promise<boolean> {
  const rows = await db
    .insert(emailDeliveryLogs)
    .values({
      id: noticeId(REPORTED, `${c.userId}/${c.trialStartsAt.getTime()}`),
      to: c.to,
      userId: c.userId,
      subject: "",
      templateType: REPORTED,
      status: "reported",
      sentAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: emailDeliveryLogs.id });
  return rows.length > 0;
}
