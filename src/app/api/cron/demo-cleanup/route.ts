import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { cleanupExpiredDemoUsers } from "@/lib/demo/cleanup";
import { isDemoMode } from "@/lib/demo/demo-mode";
import { type CronFailure, captureCronErrors } from "@/lib/utils/sentry";

// Offentlig demo (DEMO_MODE=1, docs/demo.md): sletter demokonti ældre end 24
// timer med organisation og alle data. Kører hver time. Uden demo-tilstand en
// no-op, der hverken læser eller sletter noget.
export const GET = withCronLogging("demo-cleanup", async () => {
  if (!isDemoMode()) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      metadata: { skipped: "demo-mode-off" },
    };
  }
  const errors: CronFailure[] = [];
  const result = await cleanupExpiredDemoUsers(db, undefined, errors);
  captureCronErrors(errors, "/api/cron/demo-cleanup");
  return {
    itemsProcessed: result.found,
    itemsSucceeded: result.deleted,
    itemsFailed: result.failed,
    ...(errors.length > 0 && { metadata: { errors } }),
  };
});
