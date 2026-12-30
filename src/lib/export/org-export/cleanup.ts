/**
 * Huskeliste over eksportfiler, der skal slettes: linket er udløbet,
 * organisationen eller kontoen er slettet, eller eksporten endte som fejlet,
 * efter at filen var gemt.
 *
 * Listen skrives i samme transaktion som sletningen (EXPORT_CLEANUP_SQL i
 * ORG_DATA_DELETION_SQL) eller statusskiftet, så den hverken kan mangle eller
 * stå der efter en rollback. Kunden venter aldrig på lageret: cron'en
 * data-export sletter filerne og prøver igen, til lageret svarer.
 *
 * Ligger i `verification` som `seat-stop:`-sporene. Rækken rummer kun
 * eksportens tilfældige id, aldrig organisation, navn eller mail.
 * `createdAt` er, hvornår filen skulle væk, og `updatedAt` er næste forsøg.
 */
import { and, asc, eq, lte } from "drizzle-orm";
import { isSharedProdDb } from "@/lib/config";
import type { db as dbType } from "@/lib/db";
import { dataExportRequests, verifications } from "@/lib/db/schema";
import { type CronFailure, cronFailure } from "@/lib/utils/sentry";
import { ZIP_EXPORT_TYPES } from "./access";
import {
  assertExportId,
  deleteOrgExport,
  isExportStorageConfigured,
} from "./storage";

const IDENTIFIER = "export-file";
const PREFIX = `${IDENTIFIER}:`;
/** Better Auth sletter udløbne rækker; en post må kun fjernes herfra. */
const NO_END = "9999-12-31T00:00:00Z";

const RETRY_AFTER_MS = 15 * 60 * 1000;
/**
 * En eksport, der blev bygget under sletningen, kan gemme sin fil bagefter.
 * Længere end job.ts' STUCK_AFTER_MS, så den er færdig eller opgivet.
 */
const CONFIRM_AFTER_MS = 4 * 60 * 60 * 1000;
const STORAGE_TIMEOUT_MS = 30_000;
/** Svarer lageret ikke, må oprydningen ikke holde nye eksporter tilbage. */
const MAX_STORAGE_FAILURES = 3;
const MAX_PER_RUN = 50;

/**
 * Kører før rækkerne slettes, inde i DO-blokken. Kræver `v_orgs` og `v_user`
 * (NULL ved sletning af en organisation). Tidspunkterne er zoneløs UTC som
 * resten af skemaet.
 */
export const EXPORT_CLEANUP_SQL = `  IF to_regclass('data_export_requests') IS NOT NULL THEN
    INSERT INTO verification
      (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
    SELECT '${PREFIX}' || e.id, '${IDENTIFIER}', '{}', '9999-12-31',
           now() AT TIME ZONE 'utc', now() AT TIME ZONE 'utc'
      FROM data_export_requests e
     WHERE e.request_type IN (${ZIP_EXPORT_TYPES.map((t) => `'${t}'`).join(", ")})
       AND (e.organization_id = ANY(v_orgs) OR e.user_id = v_user)
    ON CONFLICT (id) DO UPDATE
      SET "createdAt" = excluded."createdAt", "updatedAt" = excluded."updatedAt";
  END IF;
`;

/** Sæt filen på listen. Kald det i samme transaktion som statusskiftet. */
export async function queueExportCleanup(
  db: Pick<typeof dbType, "insert">,
  requestIds: string[],
): Promise<void> {
  if (requestIds.length === 0) return;
  const now = new Date();
  const row = {
    identifier: IDENTIFIER,
    value: "{}",
    expiresAt: new Date(NO_END),
    createdAt: now,
    updatedAt: now,
  };
  await db
    .insert(verifications)
    .values(requestIds.map((id) => ({ id: PREFIX + id, ...row })))
    .onConflictDoUpdate({
      target: verifications.id,
      set: { createdAt: now, updatedAt: now },
    });
}

/** Sletter alle versioner af filen; kaster, hvis lageret ikke svarer i tide. */
export async function deleteExportFile(requestId: string): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      deleteOrgExport(requestId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Lageret svarede ikke i tide")),
          STORAGE_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sletter filerne på listen. En post fjernes først, når et opslag mindst
 * CONFIRM_AFTER_MS efter sletningen ikke finder en eneste version.
 */
export async function runExportCleanup(
  db: typeof dbType,
): Promise<CronFailure[]> {
  // En instans på en delt database har en anden mappe i lageret. Den ville
  // ikke finde filen og fjerne posten for den rigtige instans.
  if (isSharedProdDb() || !isExportStorageConfigured()) return [];

  const errors: CronFailure[] = [];
  let storageFailures = 0;
  for (let i = 0; i < MAX_PER_RUN; i++) {
    const now = new Date();
    const retryAt = new Date(now.getTime() + RETRY_AFTER_MS);
    // Posten tages ved at flytte næste forsøg, så to samtidige kørsler ikke
    // får den samme.
    const [entry] = await db
      .update(verifications)
      .set({ updatedAt: retryAt })
      .where(
        eq(
          verifications.id,
          db
            .select({ id: verifications.id })
            .from(verifications)
            .where(
              and(
                eq(verifications.identifier, IDENTIFIER),
                lte(verifications.updatedAt, now),
              ),
            )
            .orderBy(asc(verifications.updatedAt))
            .limit(1)
            .for("update", { skipLocked: true }),
        ),
      )
      .returning({ id: verifications.id, since: verifications.createdAt });
    if (!entry) break;

    // Er filen sat på listen igen imens, står der et nyt tidspunkt, og så
    // skal posten blive.
    const unchanged = and(
      eq(verifications.id, entry.id),
      eq(verifications.updatedAt, retryAt),
    );
    const requestId = entry.id.slice(PREFIX.length);
    try {
      if (await isStillInUse(db, requestId)) {
        await db.delete(verifications).where(unchanged);
        continue;
      }
      const deleted = await deleteExportFile(requestId);
      const confirmAt = entry.since.getTime() + CONFIRM_AFTER_MS;
      if (deleted === 0 && now.getTime() >= confirmAt) {
        await db.delete(verifications).where(unchanged);
      } else if (confirmAt > retryAt.getTime()) {
        await db
          .update(verifications)
          .set({ updatedAt: new Date(confirmAt) })
          .where(unchanged);
      }
    } catch (err) {
      errors.push(cronFailure(requestId, err, "Sletning af eksport"));
      if (++storageFailures >= MAX_STORAGE_FAILURES) break;
    }
  }
  return errors;
}

/**
 * En eksport, der venter, bygges eller kan hentes, røres aldrig herfra.
 * Udløber eller fejler den senere, kommer den på listen igen.
 */
async function isStillInUse(
  db: typeof dbType,
  requestId: string,
): Promise<boolean> {
  assertExportId(requestId);
  const row = await db.query.dataExportRequests.findFirst({
    where: eq(dataExportRequests.id, requestId),
    columns: { status: true },
  });
  return !!row && row.status !== "failed" && row.status !== "expired";
}
