import { type CronFailure, cronFailure } from "@/lib/utils/sentry";

/**
 * The channels `sendNotification` could not reach. It catches per channel and
 * returns the outcome instead of throwing, so a cron run has to read it.
 */
export function channelFailures(
  id: string,
  results:
    | ReadonlyArray<{ channel: string; success: boolean; error?: string }>
    | undefined,
  label: string,
): CronFailure[] {
  return (results ?? [])
    .filter((r) => !r.success)
    .map((r) => cronFailure(id, r.error, `${label} (${r.channel})`));
}
