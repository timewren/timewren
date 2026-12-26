import {
  and,
  between,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { union } from "drizzle-orm/pg-core";
import { mailStart } from "@/lib/billing/mail-start";
import { db } from "@/lib/db";
import {
  invoices,
  projects,
  sentEmails,
  sessions,
  subscriptions,
  tasks,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { unbilledTimeEntryFilter } from "@/lib/invoicing/unbilled";
import { ACTIVATION_DRIP_MAX_AGE_DAYS } from "@/lib/onboarding/activation";

/**
 * Hvem kan have noget at få i dag? Mailjobbene slår flere ting op pr. bruger,
 * og de fleste brugere har intet at få. Hver funktion her finder på få
 * forespørgsler dem, det kan betale sig at se på; jobbets egen løkke afgør
 * stadig, hvem der får hvad.
 *
 * Reglen er, at listen må være for lang, aldrig for kort. Betingelserne er
 * derfor bredere end løkkens: uden organisation, kanaler og fravalg. Ændres en
 * betingelse i et job, skal den ændres her (route-candidates.integration.test
 * sammenligner jobbene med og uden udvælgelsen).
 */
type Candidates = Pick<ReadonlySet<string>, "has">;

const DAY_MS = 86_400_000;
const OPEN_TASK = ["backlog", "todo", "in_progress"];

const toSet = (rows: { id: string | null }[]): Candidates =>
  new Set(rows.flatMap(({ id }) => (id ? [id] : [])));

const timeBetween = (from: Date, to: Date) =>
  db
    .select({ id: timeEntries.userId })
    .from(timeEntries)
    .where(between(timeEntries.date, from, to));

/** weekly-summary: tid i ugen. */
export async function usersWithTime(from: Date, to: Date): Promise<Candidates> {
  return toSet(
    await db
      .selectDistinct({ id: timeEntries.userId })
      .from(timeEntries)
      .where(between(timeEntries.date, from, to)),
  );
}

/** monthly-summary: tid eller fakturaer i måneden. */
export async function usersWithTimeOrInvoices(
  from: Date,
  to: Date,
): Promise<Candidates> {
  return toSet(
    await union(
      timeBetween(from, to),
      db
        .select({ id: invoices.userId })
        .from(invoices)
        .where(between(invoices.issueDate, from, to)),
    ),
  );
}

/** unbilled-reminder: mindst én ufaktureret post. */
export async function usersWithUnbilledTime(): Promise<Candidates> {
  return toSet(
    await db
      .selectDistinct({ id: timeEntries.userId })
      .from(timeEntries)
      .where(unbilledTimeEntryFilter({ userId: "", withoutScope: true })),
  );
}

/**
 * inactivity-check: ingen session siden `threshold`, men aktivitet inden for
 * de seneste 30 dage. Uden den sidste del er det drip-emails' win-back.
 */
export async function usersGoneQuiet(
  threshold: Date,
  now: Date,
): Promise<Candidates> {
  const oldest = new Date(now.getTime() - 30 * DAY_MS);
  const [quiet, recent] = await Promise.all([
    union(
      db
        .select({ id: sessions.userId })
        .from(sessions)
        .where(
          and(
            gte(sessions.createdAt, oldest),
            lt(sessions.createdAt, threshold),
          ),
        ),
      db
        .select({ id: timeEntries.userId })
        .from(timeEntries)
        .where(
          and(
            gte(timeEntries.createdAt, oldest),
            lt(timeEntries.createdAt, threshold),
          ),
        ),
    ),
    db
      .selectDistinct({ id: sessions.userId })
      .from(sessions)
      .where(gte(sessions.createdAt, threshold)),
  ]);
  const active = toSet(recent);
  return toSet(quiet.filter(({ id }) => id && !active.has(id)));
}

/** daily-digest: opgaver med frist til og med i dag, eller noget gjort i går. */
export async function usersWithDigest(range: {
  yesterday: Date;
  today: Date;
  tomorrow: Date;
}): Promise<Candidates> {
  return toSet(
    await union(
      db
        .select({ id: tasks.userId })
        .from(tasks)
        .where(
          or(
            and(
              lte(tasks.deadline, range.tomorrow),
              inArray(tasks.status, OPEN_TASK),
            ),
            and(
              eq(tasks.status, "done"),
              between(tasks.updatedAt, range.yesterday, range.today),
            ),
          ),
        ),
      timeBetween(range.yesterday, range.today),
    ),
  );
}

/** deadline-alerts: opgaver og projekter med frist inden for vinduerne. */
export async function usersWithDeadlines(range: {
  tasksBefore: Date;
  projectsFrom: Date;
  projectsTo: Date;
}): Promise<Candidates> {
  return toSet(
    await union(
      db
        .select({
          id: sql<string>`coalesce(${tasks.assignedToUserId}, ${tasks.userId})`,
        })
        .from(tasks)
        .where(
          and(
            lte(tasks.deadline, range.tasksBefore),
            inArray(tasks.status, OPEN_TASK),
          ),
        ),
      db
        .select({ id: sql<string>`${projects.userId}` })
        .from(projects)
        .where(
          and(
            eq(projects.status, "active"),
            between(projects.endDate, range.projectsFrom, range.projectsTo),
          ),
        ),
    ),
  );
}

/** Drip-mails, som også brugere uden nylig aktivitet kan få. */
const DRIPS_FOR_ANYONE = ["drip_need_help", "drip_getting_started"];
/** Kun når de har en startdato; ellers kan ingen få dem. */
const WIN_BACK_DRIPS = ["drip_win_back_60", "drip_win_back_30"];

/**
 * drip-emails, den daglige kørsel: nye konti, konti der mangler en af de
 * mails alle kan få, konti med aktivitet for nylig og prøveperioder, der er
 * ved at udløbe. Tilbage bliver gamle konti, som har fået det hele.
 */
export async function usersDueForDrip(now: Date): Promise<Candidates> {
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const forAnyone = mailStart("WIN_BACK_EMAILS_FROM", now.getTime())
    ? [...DRIPS_FOR_ANYONE, ...WIN_BACK_DRIPS]
    : DRIPS_FOR_ANYONE;
  return toSet(
    await union(
      db
        .select({ id: users.id })
        .from(users)
        .where(
          or(
            // Én dag i overskud: løkken runder antallet af dage ned.
            gt(users.createdAt, ago(ACTIVATION_DRIP_MAX_AGE_DAYS + 2)),
            // Ubekræftet, eller velkomstmailen venter.
            sql`${users.emailVerified} is not true`,
            sql`${users.signupReminders} is not null`,
            sql`(select count(distinct ${sentEmails.emailType}) from ${sentEmails}
              where ${sentEmails.userId} = ${users.id}
                and ${inArray(sentEmails.emailType, forAnyone)}
            ) < ${forAnyone.length}`,
          ),
        ),
      db
        .select({ id: sessions.userId })
        .from(sessions)
        .where(gte(sessions.createdAt, ago(15))),
      db
        .select({ id: sql<string>`${timeEntries.userId}` })
        .from(timeEntries)
        .where(gte(timeEntries.createdAt, ago(15))),
      db
        .select({ id: subscriptions.userId })
        .from(subscriptions)
        .where(between(subscriptions.trialEndsAt, ago(1), ago(-7))),
    ),
  );
}
