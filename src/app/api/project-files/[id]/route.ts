import { and, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { resolveActiveOrgId } from "@/lib/auth/active-org";
import { db } from "@/lib/db";
import { projectExpenses, projectFiles, projects } from "@/lib/db/schema";
import { resolveModuleAccess } from "@/lib/permissions/role-access";
import { canViewAllOrgTime } from "@/lib/permissions/server";
import { prefixKey } from "@/lib/s3";
import { isStorageConfigured } from "@/lib/storage/config";
import { getObjectStream } from "@/lib/storage/objects";
import { getAccessibleClientIds } from "@/lib/trpc/routers/clientAccess";
import { resolveModules } from "@/lib/trpc/routers/enterprise/middleware";
import { taskImageKeyFromUrl } from "@/lib/upload/s3";

/**
 * Serverer et billede eller bilag fra en sag (project_files). Adgang: filen
 * ligger i brugerens aktive org, rollen må læse projekter, og et
 * kundebegrænset medlem skal have adgang til sagens kunde. Projektmodulet
 * skal være slået til, og en kvittering vises kun for udlæggets ejer og dem,
 * der ser alle medarbejderes tid. Alle afvisninger
 * efter login er 404, så ruten ikke afslører filer i andre orgs.
 */

const NOT_FOUND = () =>
  NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const userId = session.user.id;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NOT_FOUND();

  const orgId = await resolveActiveOrgId({
    db,
    userId,
    session: session as unknown as Record<string, unknown>,
  });
  if (!orgId) return NOT_FOUND();
  if ((await resolveModuleAccess(db, userId, orgId, "projects")) === "none") {
    return NOT_FOUND();
  }
  if (!(await resolveModules(db, orgId)).isEnabled("projects")) {
    return NOT_FOUND();
  }

  const [row] = await db
    .select({
      file: projectFiles,
      clientId: projects.clientId,
      expenseUserId: projectExpenses.userId,
    })
    .from(projectFiles)
    .innerJoin(projects, eq(projects.id, projectFiles.projectId))
    .leftJoin(projectExpenses, eq(projectExpenses.id, projectFiles.expenseId))
    .where(and(eq(projectFiles.id, id), eq(projectFiles.organizationId, orgId)))
    .limit(1);
  if (!row || row.file.isArchived) return NOT_FOUND();
  if (row.clientId) {
    const accessible = await getAccessibleClientIds(db, userId, orgId);
    if (accessible !== null && !accessible.includes(row.clientId)) {
      return NOT_FOUND();
    }
  }
  // Kvitteringer følger udlægget (som jobs.expenses.list): kun ejeren af
  // udlægget og dem, der ser alle medarbejderes tid.
  if (
    row.file.expenseId &&
    row.expenseUserId !== userId &&
    !(await canViewAllOrgTime(db, orgId, userId))
  ) {
    return NOT_FOUND();
  }

  const file = row.file;
  const isPdf = file.contentType === "application/pdf";
  const baseHeaders: Record<string, string> = {
    // Kun de to typer, uploaden tillader, så en fil aldrig serveres som html
    "Content-Type": isPdf ? "application/pdf" : "image/jpeg",
    "Content-Disposition": `inline; filename="${encodeURIComponent(file.filename)}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };

  if (file.content) {
    return new NextResponse(new Uint8Array(file.content), {
      headers: {
        ...baseHeaders,
        "Content-Length": String(file.content.length),
      },
    });
  }

  const key = taskImageKeyFromUrl(file.storageUrl);
  if (!key || !isStorageConfigured()) return NOT_FOUND();
  try {
    const object = await getObjectStream(prefixKey(key));
    if (!object) return NOT_FOUND();
    if (object.contentLength !== undefined) {
      baseHeaders["Content-Length"] = String(object.contentLength);
    }
    return new NextResponse(object.stream, {
      status: 200,
      headers: baseHeaders,
    });
  } catch (error) {
    console.error("[Files] Kunne ikke læse sagsfil:", error);
    return NextResponse.json({ error: "Could not read file" }, { status: 500 });
  }
}
