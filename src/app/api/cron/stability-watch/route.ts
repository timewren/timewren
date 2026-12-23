import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { sampleDbPressure } from "@/lib/stability/db-pressure";
import { runStabilityWatch } from "@/lib/stability/run";

/**
 * Stabilitetsvagten: kører detektorerne for timer- og datafejl over
 * vinduet siden forrige kørsel, gemmer fund i stability_findings og
 * alarmerer (Discord + Sentry) ved tilstandsskift. Se
 * docs/runbooks/timer-fejlsoegning.md og /admin/stabilitet.
 *
 * Databasens belastning måles først, på egen forbindelse: er poolen fuld,
 * venter resten af kørslen, og så er presset måske ovre.
 *
 * Schedule: hvert 15. minut (cron/entrypoint.sh)
 */
export const GET = withCronLogging(
  "stability-watch",
  async (request, [dbPressure]) => {
    const forcePrepaid = new URL(request.url).searchParams.has("prepaid");
    const summary = await runStabilityWatch(db, { forcePrepaid, dbPressure });
    return {
      itemsProcessed: summary.detected,
      itemsSucceeded: summary.ran.length,
      itemsFailed: summary.failed.length,
      metadata: { ...summary },
    };
  },
  () => Promise.allSettled([sampleDbPressure()]),
);
