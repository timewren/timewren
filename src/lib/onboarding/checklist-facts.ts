import { sql } from "drizzle-orm";
import type { db as Db } from "@/lib/db";
import {
  type ChecklistStepKey,
  checklistMarker,
} from "@/lib/onboarding/checklist";
import { lockEventKey } from "@/lib/telemetry/track";

type Database = typeof Db;

/**
 * Fakta til tjeklisten, som activationStatus ikke allerede henter.
 * Eksempelkunder (isDemoData) og arkiverede kunder tæller ikke.
 *
 * - En kunde har timepris, når kunden selv har en, eller når brugeren har
 *   en global timepris (rate-hierarkiet: projekt → kunde → global).
 * - "Enhed" er en desktop-app, en mobilapp med push-token, eller tid/timer
 *   fra browserudvidelsen, desktop eller mobil.
 * - `accessibleClientIds` er medlemmets kundeadgang (getAccessibleClientIds):
 *   null = alle kunder, ellers kun de tildelte. Ellers kunne et medlem med
 *   begrænset adgang få en anden kundes id via trinnets redigeringslink.
 */
export async function loadChecklistFacts(
  db: Database,
  userId: string,
  orgId: string | null,
  accessibleClientIds: string[] | null = null,
): Promise<{
  hasClientWithRate: boolean;
  clientWithoutRateId: string | null;
  hasDevice: boolean;
}> {
  const owner = orgId
    ? sql`c.organization_id = ${orgId}`
    : sql`c.user_id = ${userId}`;
  const scope =
    accessibleClientIds === null
      ? owner
      : accessibleClientIds.length === 0
        ? sql`FALSE`
        : sql`${owner} AND c.id IN (${sql.join(
            accessibleClientIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`;
  const rows = (await db.execute(sql`
    SELECT
      (SELECT c.id FROM clients c
        WHERE ${scope} AND NOT c.is_demo_data AND c.is_archived IS NOT TRUE
          AND COALESCE(c.default_hourly_rate, 0) > 0
        LIMIT 1) AS rated_client,
      (SELECT c.id FROM clients c
        WHERE ${scope} AND NOT c.is_demo_data AND c.is_archived IS NOT TRUE
          AND COALESCE(c.default_hourly_rate, 0) <= 0
        ORDER BY c.created_at
        LIMIT 1) AS unrated_client,
      (SELECT COALESCE(u.default_hourly_rate, 0) > 0
         FROM "user" u WHERE u.id = ${userId}) AS global_rate,
      (EXISTS (SELECT 1 FROM desktop_device d WHERE d.user_id = ${userId})
        OR EXISTS (SELECT 1 FROM mobile_push_tokens m WHERE m.user_id = ${userId})
        OR EXISTS (SELECT 1 FROM product_events pe WHERE pe.user_id = ${userId}
          AND pe.source IN ('extension', 'desktop'))
        OR EXISTS (SELECT 1 FROM timer_events te WHERE te.user_id = ${userId}
          AND te.source IN ('extension', 'desktop', 'mobile'))) AS has_device
  `)) as unknown as Array<{
    rated_client: string | null;
    unrated_client: string | null;
    global_rate: boolean | null;
    has_device: boolean | null;
  }>;
  const row = rows[0];
  const hasAnyClient = !!row?.rated_client || !!row?.unrated_client;
  return {
    hasClientWithRate:
      !!row?.rated_client || (hasAnyClient && row?.global_rate === true),
    clientWithoutRateId:
      row?.rated_client || row?.global_rate
        ? null
        : (row?.unrated_client ?? null),
    hasDevice: row?.has_device === true,
  };
}

/**
 * Måling: `checklist.step_done` én gang pr. bruger og trin (uden persondata,
 * kun trinnets navn). Selve eventen er nøglen: den skrives kun, hvis den
 * ikke findes, under en lås pr. bruger og trin (samtidige kald). Markøren i
 * onboarding_progress.completed_steps sparer blot skrivningen ved næste
 * besøg; "Genstart onboarding" sletter markørerne, men eventen tælles ikke
 * igen. Fire-and-forget: må aldrig vælte Hjem.
 */
export function recordChecklistSteps(
  db: Database,
  userId: string,
  orgId: string | null,
  done: ChecklistStepKey[],
  alreadyMarked: string[] | null | undefined,
): void {
  const fresh = done.filter(
    (key) => !(alreadyMarked ?? []).includes(checklistMarker(key)),
  );
  if (fresh.length === 0) return;
  void (async () => {
    await db.execute(sql`
      INSERT INTO onboarding_progress (user_id, completed_steps)
      VALUES (${userId}, ARRAY[]::text[])
      ON CONFLICT (user_id) DO NOTHING
    `);
    for (const key of fresh) {
      const marker = checklistMarker(key);
      await db.transaction(async (tx) => {
        await tx.execute(lockEventKey(userId, `checklist.step_done:${key}`));
        await tx.execute(sql`
          UPDATE onboarding_progress
             SET completed_steps = array_append(COALESCE(completed_steps, ARRAY[]::text[]), ${marker}),
                 updated_at = now()
           WHERE user_id = ${userId}
             AND NOT (${marker} = ANY(COALESCE(completed_steps, ARRAY[]::text[])))
        `);
        await tx.execute(sql`
          INSERT INTO product_events (user_id, organization_id, event, metadata)
          SELECT ${userId}, ${orgId}, 'checklist.step_done', jsonb_build_object('step', ${key}::text)
          WHERE NOT EXISTS (
            SELECT 1 FROM product_events
             WHERE user_id = ${userId}
               AND event = 'checklist.step_done'
               AND metadata->>'step' = ${key}
          )
        `);
      });
    }
  })().catch((err) => {
    console.error(
      "[Telemetry] checklist.step_done kunne ikke gemmes:",
      err instanceof Error ? err.message : err,
    );
  });
}
