/**
 * Baggrundsjobbet for ZIP-eksporter, både hele organisationen (`org_full`) og
 * den enkelte brugers egne data (`user_full`). Kaldes fra
 * /api/cron/data-export hvert 2. minut:
 * 1. udløbne eksporter markeres udløbet, og deres filer slettes sammen med de
 *    andre på listen i cleanup.ts,
 * 2. eksporter, der er gået i stå, markeres fejlet,
 * 3. højst én ventende eksport tages atomisk og bygges.
 */

import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { tr } from "@/i18n/server-text";
import { getAppUrl } from "@/lib/config";
import type { db as dbType } from "@/lib/db";
import { dataExportRequests, users } from "@/lib/db/schema";
import { sendDataExportReady } from "@/lib/email/data-export";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { revealToken } from "@/lib/security/token-hash";
import { getOrgRole } from "@/lib/trpc/middleware/org-role";
import {
  type CronFailure,
  captureCronErrors,
  cronFailure,
} from "@/lib/utils/sentry";
import {
  ORG_EXPORT_DOWNLOADABLE,
  USER_EXPORT_REQUEST_TYPE,
  ZIP_EXPORT_TYPES,
} from "./access";
import { queueExportCleanup, runExportCleanup } from "./cleanup";
import { isExportStorageConfigured, putOrgExportStream } from "./storage";
import { generateOrgExportZip, generateUserExportZip } from "./zip";

const STUCK_AFTER_MS = 3 * 60 * 60 * 1000;

export interface OrgExportJobResult {
  processed: number;
  succeeded: number;
  failed: number;
  errors: CronFailure[];
}

export async function processOrgExports(
  db: typeof dbType,
): Promise<OrgExportJobResult> {
  const result: OrgExportJobResult = {
    processed: 0,
    succeeded: 0,
    failed: 0,
    errors: [],
  };
  const now = new Date();

  // 1. Udløbne: sæt filerne på listen, og markér dem. Listen tager dem på
  // skift, så en fil, der ikke kan slettes, aldrig spærrer for de andre. Listen
  // skrives først som i EXPORT_CLEANUP_SQL, så de to ikke kan låse hinanden.
  await db.transaction(async (tx) => {
    const expired = await tx
      .select({ id: dataExportRequests.id })
      .from(dataExportRequests)
      .where(
        and(
          inArray(dataExportRequests.requestType, [...ZIP_EXPORT_TYPES]),
          inArray(dataExportRequests.status, [...ORG_EXPORT_DOWNLOADABLE]),
          lte(dataExportRequests.expiresAt, now),
        ),
      )
      .orderBy(dataExportRequests.id);
    if (expired.length === 0) return;
    const ids = expired.map(({ id }) => id);
    if (isExportStorageConfigured()) await queueExportCleanup(tx, ids);
    await tx
      .update(dataExportRequests)
      .set({ status: "expired" })
      .where(inArray(dataExportRequests.id, ids));
  });
  result.errors.push(...(await runExportCleanup(db)));

  // 2. Gået i stå (fx genstart midt i en kørsel). Regnes fra starten
  // (processedAt), så ventetid i køen ikke tæller med. Filen kan være gemt.
  const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS);
  const stalled = await tr("serverExports", "readme.jobStalled");
  await db.transaction(async (tx) => {
    const stuck = await tx
      .update(dataExportRequests)
      .set({ status: "failed", errorMessage: stalled })
      .where(
        and(
          inArray(dataExportRequests.requestType, [...ZIP_EXPORT_TYPES]),
          eq(dataExportRequests.status, "processing"),
          or(
            lte(dataExportRequests.processedAt, stuckBefore),
            and(
              isNull(dataExportRequests.processedAt),
              lte(dataExportRequests.createdAt, stuckBefore),
            ),
          ),
        ),
      )
      .returning({ id: dataExportRequests.id });
    await queueExportCleanup(
      tx,
      stuck.map(({ id }) => id),
    );
  });

  // 3. Tag én ventende eksport atomisk, så overlappende kørsler ikke bygger
  // den samme to gange.
  const claimed = (await db.execute(sql`
    update ${dataExportRequests}
    set status = 'processing',
        processed_at = ${new Date().toISOString()}::timestamp
    where id = (
      select id from ${dataExportRequests}
      where status = 'pending'
        and request_type in (${sql.join(
          ZIP_EXPORT_TYPES.map((type) => sql`${type}`),
          sql`, `,
        )})
      order by created_at
      limit 1
      for update skip locked
    )
    returning id
  `)) as unknown as { id: string }[];
  const claimedId = claimed[0]?.id;
  if (!claimedId) return finish(result);

  result.processed++;
  const request = await db.query.dataExportRequests.findFirst({
    where: eq(dataExportRequests.id, claimedId),
  });
  if (!request) return finish(result);

  const isUserExport = request.requestType === USER_EXPORT_REQUEST_TYPE;
  // README, filoversigt og fejltekster på bestillerens sprog.
  const locale = await getRecipientLocale({ userId: request.userId });
  let ready = false;
  try {
    // Rollen tjekkes igen. Organisations-eksporten kræver stadig ejer eller
    // administrator (en administrator kan være sat ned siden bestillingen).
    // Bruger-eksporten kræver bare, at man stadig er medlem, uanset rolle.
    if (!isUserExport && !request.organizationId)
      throw new Error(
        await tr("serverExports", "readme.notOwnerAnymore", undefined, locale),
      );
    if (request.organizationId) {
      const role = await getOrgRole(db, request.userId, request.organizationId);
      if (isUserExport) {
        if (!role) {
          throw new Error(
            await tr(
              "serverExports",
              "readme.notMemberAnymore",
              undefined,
              locale,
            ),
          );
        }
      } else if (role !== "owner" && role !== "admin") {
        throw new Error(
          await tr(
            "serverExports",
            "readme.notOwnerAnymore",
            undefined,
            locale,
          ),
        );
      }
    }

    // ZIP'en streames til objektlageret og samles aldrig i hukommelsen. Uden
    // lager er der intet sted at gemme den, og download-ruten bygger ikke en
    // ny, så det er en fejl nu frem for et dødt link senere.
    if (!isExportStorageConfigured()) {
      throw new Error(
        await tr("serverExports", "readme.storageMissing", undefined, locale),
      );
    }
    const scope = { orgId: request.organizationId, userId: request.userId };
    let byteLength = 0;
    await putOrgExportStream(request.id, async (out) => {
      const written = isUserExport
        ? await generateUserExportZip(db, scope, out, undefined, locale)
        : await generateOrgExportZip(db, scope, out, undefined, locale);
      byteLength = written.byteLength;
    });

    // Slettet eller opgivet, mens filen blev bygget: ingen kan hente den, så
    // den skal væk igen.
    const [saved] = await db
      .update(dataExportRequests)
      .set({
        status: "ready",
        processedAt: new Date(),
        fileSizeBytes: byteLength,
      })
      .where(stillProcessing(request.id))
      .returning({ id: dataExportRequests.id });
    if (!saved) {
      await queueExportCleanup(db, [request.id]);
      return finish(result);
    }
    ready = true;
    result.succeeded++;

    const user = await db.query.users.findFirst({
      where: eq(users.id, request.userId),
      columns: { name: true, email: true },
    });
    const downloadToken = revealToken(request.downloadTokenEncrypted);
    if (user && downloadToken) {
      const appUrl = getAppUrl();
      try {
        await sendDataExportReady({
          to: user.email,
          recipientName: user.name,
          downloadUrl: `${appUrl}/api/data-export/${downloadToken}`,
          expiresAt: request.expiresAt.toISOString(),
          format: request.format,
          userId: request.userId,
          scope: isUserExport ? "user" : "organization",
        });
      } catch (emailErr) {
        console.error(
          `Mail om ${isUserExport ? "bruger" : "organisations"}-eksport ${request.id} fejlede:`,
          emailErr,
        );
      }
    }
  } catch (err) {
    const message = (err as Error).message;
    // En færdig eksport kan hentes, selv om noget bagefter fejlede. Ellers kan
    // filen være gemt, før det gik galt.
    if (!ready) {
      await db.transaction(async (tx) => {
        await tx
          .update(dataExportRequests)
          .set({ status: "failed", errorMessage: message.slice(0, 500) })
          .where(stillProcessing(request.id));
        await queueExportCleanup(tx, [request.id]);
      });
    }
    result.failed++;
    result.errors.push(
      cronFailure(
        request.id,
        message,
        isUserExport ? "Bruger-eksport" : "Organisations-eksport",
      ),
    );
  }

  return finish(result);
}

const stillProcessing = (id: string) =>
  and(
    eq(dataExportRequests.id, id),
    eq(dataExportRequests.status, "processing"),
  );

function finish(result: OrgExportJobResult): OrgExportJobResult {
  if (result.errors.length > 0) {
    captureCronErrors(result.errors, "/api/cron/data-export");
  }
  return result;
}
