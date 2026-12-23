import { MAX_ELAPSED_SECONDS } from "./server-timing";

/** Above this the save dialog asks whether the timer was forgotten. */
export const LONG_SESSION_SECONDS = 12 * 60 * 60;

export function isLongSession(durationSeconds: number): boolean {
  return durationSeconds > LONG_SESSION_SECONDS;
}

/** A day or more is never saved before the end time has been corrected. */
export function canSaveLongSession(durationSeconds: number): boolean {
  return durationSeconds > 0 && durationSeconds < MAX_ELAPSED_SECONDS;
}

/**
 * Tracked seconds when the session really ended at `newEnd`. The time cut off
 * is work time, so breaks earlier in the session stay subtracted. The timer
 * stops counting at 24 hours; from there only the time span is known.
 */
export function durationUntil(
  session: { durationSeconds: number; startTime: Date; endTime: Date },
  newEnd: Date,
): number {
  const span = (newEnd.getTime() - session.startTime.getTime()) / 1000;
  const cut = (session.endTime.getTime() - newEnd.getTime()) / 1000;
  if (!Number.isFinite(span) || span <= 0 || cut < 0) return 0;
  const kept =
    session.durationSeconds >= MAX_ELAPSED_SECONDS
      ? session.durationSeconds
      : session.durationSeconds - cut;
  return Math.max(0, Math.round(Math.min(span, kept)));
}
