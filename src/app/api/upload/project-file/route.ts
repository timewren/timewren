import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { z } from "zod";
import { tr } from "@/i18n/server-text";
import { auth } from "@/lib/auth";
import { resolveActiveOrgId } from "@/lib/auth/active-org";
import { db } from "@/lib/db";
import {
  projectExpenses,
  projectFiles,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import { resolveModuleAccess } from "@/lib/permissions/role-access";
import { canViewAllOrgTime } from "@/lib/permissions/server";
import { isStorageConfigured } from "@/lib/storage/config";
import { getAccessibleClientIds } from "@/lib/trpc/routers/clientAccess";
import { resolveModules } from "@/lib/trpc/routers/enterprise/middleware";
import { resolvePlanTier } from "@/lib/trpc/trpc";
import {
  readFormDataWithLimit,
  SHARP_INPUT_OPTIONS,
} from "@/lib/upload/limits";
import {
  newTaskImageKey,
  ORG_ID_META,
  UPLOADED_BY_META,
  uploadToS3,
} from "@/lib/upload/s3";
import { rateLimiter, userRateLimitKey } from "@/lib/utils/rate-limiter";

/**
 * Upload af billeder og bilag til en sag (håndværk). Multipart med felterne
 * `file`, `projectId` og valgfrit `kind` (photo|receipt), `tag`
 * (before|after), `caption`, `timeEntryId` og `expenseId`.
 *
 * Billeder skaleres til højst 1920 px JPEG og lægges privat i S3 som
 * opgavebillederne (src/lib/upload/s3.ts). Uden S3 (selvhost) og for PDF-bilag
 * gemmes filen i databasen som task_attachments.content. Filen serveres kun
 * gennem /api/project-files/[id], der tjekker organisationen.
 *
 * Kræver skriveadgang til modulet "time" (som materialer og kørsel), at
 * projektmodulet er slået til, og et aktivt abonnement.
 */

const MAX_SIZE = 10 * 1024 * 1024;
const MAX_DB_PDF = 5 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic"];
const PDF_TYPE = "application/pdf";

const fieldsSchema = z.object({
  projectId: z.string().uuid(),
  kind: z.enum(["photo", "receipt"]).default("photo"),
  tag: z.enum(["before", "after"]).nullable().default(null),
  caption: z.string().trim().max(300).nullable().default(null),
  timeEntryId: z.string().uuid().nullable().default(null),
  expenseId: z.string().uuid().nullable().default(null),
});

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === "string" && value !== "" ? value : undefined;
}

export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const userId = session.user.id;

  const rate = await rateLimiter.check(
    userRateLimitKey(userId, "upload"),
    "upload",
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: await tr("serverErrors", "api.tooManyRequestsLater") },
      { status: 429 },
    );
  }

  const orgId = await resolveActiveOrgId({
    db,
    userId,
    session: session as unknown as Record<string, unknown>,
  });
  if (!orgId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if ((await resolveModuleAccess(db, userId, orgId, "time")) !== "write") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  // Som jobs-routeren: projektmodulet skal være slået til, og skrivning
  // kræver et aktivt abonnement (moduleWriteProcedure → hasActiveSubscription).
  if (!(await resolveModules(db, orgId)).isEnabled("projects")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  try {
    await resolvePlanTier({ db, session: { user: { id: userId } }, orgId });
  } catch (error) {
    if (error instanceof TRPCError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    throw error;
  }

  const form = await readFormDataWithLimit(request, MAX_SIZE);
  if (!form) {
    return NextResponse.json(
      { error: "File too large (max 10 MB)" },
      { status: 413 },
    );
  }
  const parsed = fieldsSchema.safeParse({
    projectId: field(form, "projectId"),
    kind: field(form, "kind"),
    tag: field(form, "tag") ?? null,
    caption: field(form, "caption") ?? null,
    timeEntryId: field(form, "timeEntryId") ?? null,
    expenseId: field(form, "expenseId") ?? null,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid fields" }, { status: 400 });
  }
  const input = parsed.data;
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  const isPdf = file.type === PDF_TYPE;
  if (!isPdf && !IMAGE_TYPES.includes(file.type)) {
    return NextResponse.json({ error: "Invalid file type" }, { status: 400 });
  }
  if (file.size > (isPdf ? MAX_DB_PDF : MAX_SIZE)) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }

  // Sagen skal ligge i den aktive org, og et kundebegrænset medlem skal have
  // adgang til sagens kunde.
  const project = await db.query.projects.findFirst({
    where: and(
      eq(projects.id, input.projectId),
      eq(projects.organizationId, orgId),
    ),
    columns: { id: true, clientId: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (project.clientId) {
    const accessible = await getAccessibleClientIds(db, userId, orgId);
    if (accessible !== null && !accessible.includes(project.clientId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }
  const seesAll = await canViewAllOrgTime(db, orgId, userId);
  if (input.timeEntryId) {
    const entry = await db.query.timeEntries.findFirst({
      where: and(
        eq(timeEntries.id, input.timeEntryId),
        eq(timeEntries.organizationId, orgId),
        eq(timeEntries.projectId, project.id),
      ),
      columns: { userId: true },
    });
    if (!entry || (!seesAll && entry.userId !== userId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }
  if (input.expenseId) {
    const expense = await db.query.projectExpenses.findFirst({
      where: and(
        eq(projectExpenses.id, input.expenseId),
        eq(projectExpenses.organizationId, orgId),
        eq(projectExpenses.projectId, project.id),
      ),
      columns: { userId: true },
    });
    if (!expense || (!seesAll && expense.userId !== userId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  const raw = Buffer.from(await file.arrayBuffer());
  let content: Buffer | null = null;
  let storageUrl: string | null = null;
  let contentType = file.type;
  let sizeBytes = raw.length;

  if (isPdf) {
    if (raw.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return NextResponse.json({ error: "Invalid file type" }, { status: 400 });
    }
    content = raw;
  } else {
    let jpeg: Buffer;
    try {
      jpeg = await sharp(raw, SHARP_INPUT_OPTIONS)
        .rotate()
        .resize({ width: 1920, withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
    } catch {
      return NextResponse.json(
        { error: await tr("serverErrors", "api.upload.invalidImage") },
        { status: 400 },
      );
    }
    contentType = "image/jpeg";
    sizeBytes = jpeg.length;
    if (isStorageConfigured()) {
      storageUrl = await uploadToS3(jpeg, newTaskImageKey(), "image/jpeg", {
        [UPLOADED_BY_META]: userId,
        [ORG_ID_META]: orgId,
      });
    } else {
      content = jpeg;
    }
  }

  const baseName = (file.name || "fil").slice(0, 200);
  const [row] = await db
    .insert(projectFiles)
    .values({
      organizationId: orgId,
      projectId: project.id,
      userId,
      timeEntryId: input.timeEntryId,
      expenseId: input.expenseId,
      kind: input.kind,
      tag: input.tag,
      caption: input.caption,
      filename: isPdf ? baseName : baseName.replace(/\.[^.]+$/, ".jpg"),
      contentType,
      sizeBytes,
      storageUrl,
      content,
    })
    .returning({
      id: projectFiles.id,
      kind: projectFiles.kind,
      tag: projectFiles.tag,
      caption: projectFiles.caption,
      filename: projectFiles.filename,
      contentType: projectFiles.contentType,
      sizeBytes: projectFiles.sizeBytes,
    });

  return NextResponse.json({ ...row, url: `/api/project-files/${row.id}` });
}
