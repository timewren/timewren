export const MAX_ELAPSED_SECONDS = 86_400;

interface ServerTimer {
  startTime?: string | number | null;
  baseSeconds?: number | null;
  elapsedSeconds?: number | null;
}

/** Elapsed seconds of a server timer row (base + live period), at most 24 h. */
export function elapsedFromServer(row: ServerTimer, now = Date.now()): number {
  let elapsed = row.elapsedSeconds || 0;
  if (row.startTime) {
    const start = new Date(row.startTime).getTime();
    const live = Math.max(0, Math.floor((now - start) / 1000));
    elapsed = (row.baseSeconds || 0) + Math.min(live, MAX_ELAPSED_SECONDS);
  }
  return Math.max(0, Math.min(elapsed, MAX_ELAPSED_SECONDS));
}

/**
 * The local clock for a running timer taken over from the server. Start and
 * base are kept exactly as they are: the tab writes them back with its next
 * sync, and the device that started the timer recognises it by its start.
 */
export function timingFromServer(
  row: ServerTimer,
  now = Date.now(),
): { startTime: number; baseTime: number; elapsedTime: number } {
  const elapsedTime = elapsedFromServer(row, now);
  return row.startTime
    ? {
        startTime: new Date(row.startTime).getTime(),
        baseTime: row.baseSeconds || 0,
        elapsedTime,
      }
    : { startTime: now - elapsedTime * 1000, baseTime: 0, elapsedTime };
}
