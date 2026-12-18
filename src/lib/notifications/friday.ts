import {
  resolveWorkSchedule,
  weeklyScheduleTotal,
} from "@/lib/coverage/coverage";
import { isoWeekdayOfDateStr, weekStartDateStr } from "@/lib/time/copenhagen";

export function fridayWeek(now: Date, timezone: string | null) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone || "Europe/Copenhagen",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  if (part("hour") !== "14" || Number(part("minute")) >= 15) return null;
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  return isoWeekdayOfDateStr(date) === 5 ? weekStartDateStr(date) : null;
}

export function needsHours(
  user: {
    workSchedule: Record<string, number> | null;
    workingDays: string[] | null;
    weeklyHourGoal: string | null;
  },
  entries: { day: number; hours: number }[],
  employeeHours?: number | string | null,
) {
  const goal = user.workSchedule
    ? weeklyScheduleTotal(
        resolveWorkSchedule(user.workSchedule, user.workingDays),
      )
    : (employeeHours ?? user.weeklyHourGoal);
  if (goal != null && Number.isFinite(Number(goal))) {
    const total = entries.reduce(
      (sum, e) => sum + Math.round(e.hours * 100),
      0,
    );
    return total < Math.round(Number(goal) * 100);
  }
  return (user.workingDays ?? ["1", "2", "3", "4", "5"]).some(
    (d) =>
      Number(d) <= 5 &&
      !entries.some((e) => e.day === Number(d) && e.hours > 0),
  );
}
