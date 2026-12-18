import { and, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  emailPreferences,
  employeeProfiles,
  mobilePushTokens,
  pushSubscriptions,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { mailT, normalizeMailLocale } from "@/lib/email/locale";
import {
  isEmployedInRange,
  loadEmploymentPeriodsForUser,
  normProfileAt,
} from "@/lib/enterprise/employment";
import {
  calculateWeeklyNorm,
  DEFAULT_WORKING_DAYS,
} from "@/lib/enterprise/timesheet";
import { loadOrgWorkSettings } from "@/lib/enterprise/work-settings";
import { fridayWeek, needsHours } from "@/lib/notifications/friday";
import { fridayPreference } from "@/lib/notifications/friday-preferences";
import { pushToUser } from "@/lib/notifications/push";
import {
  addDaysToDateStr,
  copenhagenDayStart,
  isoWeekdayOfDateStr,
  toCopenhagenDateStr,
} from "@/lib/time/copenhagen";
import { captureRouteError } from "@/lib/utils/sentry";
import { getUserOrgId } from "./get-user-org";

export async function sendFridayReminders(
  now: Date,
  quiet: (time: string, start: string, end: string) => boolean,
) {
  const result = { processed: 0, sent: 0, failed: 0 };
  // Friday 14:00 spans Friday 00:00 UTC through Saturday 02:00 UTC.
  if (
    now.getUTCDay() !== 5 &&
    !(now.getUTCDay() === 6 && now.getUTCHours() <= 2)
  )
    return result;
  const candidates = await db
    .select({
      id: users.id,
      timezone: users.timezone,
      locale: users.locale,
      workSchedule: users.workSchedule,
      workingDays: users.workingDays,
      weeklyHourGoal: users.weeklyHourGoal,
      setting: users.fridayReminder,
      last: users.fridayReminderWeek,
      quietEnabled: emailPreferences.quietHoursEnabled,
      start: emailPreferences.quietHoursStart,
      end: emailPreferences.quietHoursEnd,
    })
    .from(users)
    .leftJoin(emailPreferences, eq(emailPreferences.userId, users.id))
    .where(
      and(
        or(isNull(users.fridayReminder), eq(users.fridayReminder, true)),
        or(
          sql`exists(select 1 from ${pushSubscriptions} where ${pushSubscriptions.userId}=${users.id} and ${pushSubscriptions.isActive})`,
          sql`exists(select 1 from ${mobilePushTokens} where ${mobilePushTokens.userId}=${users.id} and ${mobilePushTokens.isActive})`,
        ),
      ),
    );
  for (const user of candidates) {
    try {
      const week = fridayWeek(now, user.timezone);
      if (
        !week ||
        user.last === week ||
        (user.quietEnabled &&
          quiet("14:00", user.start ?? "22:00", user.end ?? "08:00"))
      )
        continue;
      const orgId = await getUserOrgId(user.id);
      if (!(await fridayPreference(db, user.id, orgId, user.setting))) continue;
      const profile = orgId
        ? await db.query.employeeProfiles.findFirst({
            where: and(
              eq(employeeProfiles.organizationId, orgId),
              eq(employeeProfiles.userId, user.id),
            ),
            columns: {
              weeklyHours: true,
              workingDays: true,
              dailyNormHours: true,
              isActive: true,
            },
          })
        : null;
      if (profile && !profile.isActive) continue;
      let workSchedule = user.workSchedule;
      let employeeHours: number | undefined;
      if (profile && orgId) {
        const periods = await loadEmploymentPeriodsForUser(db, user.id, orgId);
        if (!isEmployedInRange(periods, week, addDaysToDateStr(week, 6)))
          continue;
        // The profile caches the latest contract, which may start next week.
        if (user.workSchedule) {
          workSchedule = {};
          for (let i = 0; i < 7; i++) {
            const key = String(i + 1);
            if (normProfileAt(periods, profile, addDaysToDateStr(week, i)))
              workSchedule[key] = user.workSchedule[key] ?? 0;
          }
        } else {
          const settings = await loadOrgWorkSettings(db, orgId);
          // Weekly norms have one decimal. 420 is divisible by every possible
          // workday count (1–7), so even half-cent boundaries stay exact.
          const denominator = 420;
          let tenthsScaled = 0;
          for (let i = 0; i < 7; i++) {
            const day = normProfileAt(
              periods,
              profile,
              addDaysToDateStr(week, i),
            );
            if (!day) continue;
            const days = day.workingDays ?? DEFAULT_WORKING_DAYS;
            if (days.includes(String(i + 1))) {
              const tenths = Math.round(
                calculateWeeklyNorm(day, settings) * 10,
              );
              tenthsScaled += tenths * (denominator / days.length);
            }
          }
          employeeHours = Math.round((tenthsScaled * 10) / denominator) / 100;
        }
      }
      // Entries are calendar dates in the app, independent of the push clock.
      const entries = await db.query.timeEntries.findMany({
        where: and(
          eq(timeEntries.userId, user.id),
          orgId
            ? eq(timeEntries.organizationId, orgId)
            : isNull(timeEntries.organizationId),
          gte(timeEntries.date, copenhagenDayStart(week)),
          lt(timeEntries.date, copenhagenDayStart(addDaysToDateStr(week, 7))),
        ),
        columns: { date: true, hours: true },
      });
      if (
        !needsHours(
          { ...user, workSchedule },
          entries.map((e) => ({
            day: isoWeekdayOfDateStr(toCopenhagenDateStr(e.date)),
            hours: Number(e.hours),
          })),
          employeeHours,
        )
      )
        continue;
      // Claim once across overlapping cron workers, rechecking opt-out.
      const [claimed] = await db
        .update(users)
        .set({ fridayReminderWeek: week })
        .where(
          and(
            eq(users.id, user.id),
            user.setting === null
              ? isNull(users.fridayReminder)
              : eq(users.fridayReminder, true),
            or(
              isNull(users.fridayReminderWeek),
              lt(users.fridayReminderWeek, week),
            ),
          ),
        )
        .returning({ id: users.id });
      if (!claimed) continue;
      result.processed++;
      const locale = normalizeMailLocale(user.locale);
      const t = mailT("notifications", locale);
      const delivery = await pushToUser(user.id, {
        title: t("fridayTitle"),
        body: t("fridayBody"),
        tag: `friday-${week}`,
        url: "/dashboard/time",
        locale,
      });
      if (delivery.sent > 0) result.sent++;
      else result.failed++;
    } catch (error) {
      result.failed++;
      captureRouteError(error, { route: "cron/end-of-day", userId: user.id });
    }
  }
  return result;
}
