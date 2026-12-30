/**
 * Ubetalt pause (#449) — rene helpers oven på applyUnpaidBreak, delt af
 * check-ud, check-ind-status og lønrapporten så fradraget altid beregnes ens:
 * pr. bruger pr. dag ud fra dagens samlede tilstedeværelse.
 */
import { toCopenhagenDateStr } from "@/lib/time/copenhagen";
import { fitsTimeEntry, unpaidBreakDeduction } from "./timesheet";

export type PresenceSession = {
  userId: string;
  checkedInAt: Date;
  checkedOutAt: Date | null;
  timeEntryId: string | null;
};

/**
 * Timer mellem check-ind og check-ud. Åbne sessioner tæller 0, og det gør en
 * glemt check-ud, der er lukket uden tidspost (#1741), også. Har den en post,
 * tæller den: pausen kan have bragt timerne under grænsen.
 */
export function sessionHours(session: PresenceSession): number {
  if (!session.checkedOutAt) return 0;
  const hours =
    (session.checkedOutAt.getTime() - session.checkedInAt.getTime()) /
    3_600_000;
  return session.timeEntryId || fitsTimeEntry(hours) ? hours : 0;
}

/** Samlet tilstedeværelse pr. `userId|YYYY-MM-DD` (dag = check-ind-dagen i dansk tid, som ved check-ud). */
export function presenceByUserDay(
  sessions: PresenceSession[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const s of sessions) {
    const hours = sessionHours(s);
    if (hours <= 0) continue;
    const key = `${s.userId}|${toCopenhagenDateStr(s.checkedInAt)}`;
    map.set(key, (map.get(key) ?? 0) + hours);
  }
  return map;
}

/**
 * Pause fratrukket (timer) pr. bruger for en mængde sessioner — kolonnen
 * 'Pause fratrukket (timer)' i lønrapporten. Kun brugere med et fradrag > 0
 * optræder i resultatet.
 */
export function unpaidBreakHoursByUser(
  sessions: PresenceSession[],
  breakMinutesFor: (userId: string) => number,
): Map<string, number> {
  const result = new Map<string, number>();
  for (const [key, presence] of presenceByUserDay(sessions)) {
    const userId = key.slice(0, key.indexOf("|"));
    const deducted = unpaidBreakDeduction(breakMinutesFor(userId), presence);
    if (deducted <= 0) continue;
    result.set(
      userId,
      Math.round(((result.get(userId) ?? 0) + deducted) * 100) / 100,
    );
  }
  return result;
}
