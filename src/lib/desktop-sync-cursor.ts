/**
 * How far back the next desktop pull reads past the moment this one started.
 * A row's `updatedAt` is set when it is written, not when it is committed, so
 * a transaction still open while we read commits with an older timestamp.
 */
export const DESKTOP_SYNC_OVERLAP_MS = 60_000;

/**
 * The value a device sends back as `since` on its next pull. `readStartedAt`
 * must be taken before the first table is read. Rows inside the overlap are
 * sent twice.
 */
export function desktopSyncCursor(readStartedAt: Date): string {
  return new Date(
    readStartedAt.getTime() - DESKTOP_SYNC_OVERLAP_MS,
  ).toISOString();
}
