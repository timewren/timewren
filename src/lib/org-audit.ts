import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { withImpersonator } from "@/lib/admin/impersonation-context";
import type * as schema from "@/lib/db/schema";
import { orgAuditLogs, timeEntries, users } from "@/lib/db/schema";
import type { OrgAuditAction } from "@/lib/org-audit-actions";

/**
 * Organisationens hændelseslog (org_audit_logs).
 *
 * RETENTION (#466): Loggen er append-only og SLETTES ALDRIG automatisk.
 * Tidsregistreringsloven kræver 5 års opbevaring af registreringer og et
 * uforanderligt spor på rettelser; for en offentlig arbejdsgiver med
 * persondata om sygdom er "hvem/hvornår/hvad" desuden dokumentationskrav.
 * Der findes derfor intet `expiresAt`-felt og ingen oprydnings-cron for
 * tabellen — kun sletning af hele organisationen (FK cascade) fjerner rækker.
 * Tilføj ALDRIG et cleanup-job der rører org_audit_logs uden at undtage
 * alle enterprise-actions og respektere 5-års-grænsen.
 *
 * RETENTION VS. GDPR (#479): actor_id (og timesheet_week_events.user_id)
 * er ON DELETE SET NULL, og `actor_label` bærer et tekst-snapshot af
 * aktørens navn/e-mail på hændelsestidspunktet. Hård brugersletning
 * (deleteUserAccountCompletely) sletter IKKE rækkerne — den NULLer
 * referencen og anonymiserer labelen til DELETED_USER_LABEL.
 *
 * ANONYMISERINGSPOLITIK ved brugersletning:
 *  - actor_id / user_id  -> NULL, *_label -> "Slettet bruger"
 *  - target_email        -> "Slettet bruger" hvor target_user_id = brugeren
 *  - target_user_id      -> BEVARES (opakt id uden FK; binder hændelser om
 *                           samme person sammen, ingen PII i sig selv)
 *  - metadata            -> IKKE anonymiseret: må kun indeholde før/efter-
 *                           diffs af fagdata (timer, datoer, roller, id'er).
 *                           Skriv ALDRIG navn/e-mail/CPR/fritekst om personer
 *                           i metadata — brug target_email/targetUserId.
 */

/** Label der erstatter navn/e-mail når brugeren er slettet (#479). */
export const DELETED_USER_LABEL = "Slettet bruger";

/**
 * Tekst-snapshot af en bruger til audit-rækker: "Navn (e-mail)", eller det
 * der findes. Spejler backfill-udtrykket i drizzle/0104_audit_retention.sql.
 */
export function formatUserLabel(
  user: { name?: string | null; email?: string | null } | null | undefined,
): string | null {
  if (!user) return null;
  const name = user.name?.trim() || null;
  const email = user.email?.trim() || null;
  if (name && email) return `${name} (${email})`;
  return name ?? email;
}

/** Slår navn/e-mail op på en bruger og formaterer som label; null hvis ukendt. */
export async function resolveUserLabel(
  db: Pick<PostgresJsDatabase<typeof schema>, "select">,
  userId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return formatUserLabel(row);
}

export {
  AUDIT_ACTION_CATEGORY,
  AUDIT_ACTION_LABELS,
  AUDIT_CATEGORY_LABELS,
  actionsInCategory,
  type OrgAuditAction,
  type OrgAuditCategory,
} from "@/lib/org-audit-actions";

/** Let før/efter-diff: kun felter der faktisk ændrede sig */
export function auditDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const diff: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    const a = before[key];
    const b = after[key];
    const norm = (v: unknown) =>
      v instanceof Date ? v.toISOString() : (v ?? null);
    if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) {
      diff[key] = { from: norm(a), to: norm(b) };
    }
  }
  return diff;
}

/**
 * Plukker `keys` fra en række, så et diff kun omfatter felter brugeren
 * faktisk kan ændre (ikke updatedAt, id, organizationId …).
 */
export function pickAuditFields<T extends Record<string, unknown>>(
  row: T | null | undefined,
  keys: readonly (keyof T & string)[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!row) return out;
  for (const key of keys) out[key] = row[key];
  return out;
}

/**
 * Både db-klienten og en transaktion (`tx`) accepteres — enterprise-actions
 * skal skrives i SAMME transaktion som mutationen, så loggen aldrig
 * kan vise en ændring der blev rullet tilbage (eller omvendt).
 */
export type AuditDb = Pick<
  PostgresJsDatabase<typeof schema>,
  "insert" | "select"
>;

export async function logOrgAudit(
  db: AuditDb,
  orgId: string,
  actorId: string,
  action: OrgAuditAction,
  extra?: {
    targetEmail?: string;
    targetUserId?: string;
    metadata?: Record<string, unknown>;
    /** Snapshot af aktørens navn/e-mail; slås op hvis ikke angivet (#479) */
    actorLabel?: string | null;
  },
): Promise<void> {
  try {
    const actorLabel =
      extra?.actorLabel !== undefined
        ? extra.actorLabel
        : await resolveUserLabel(db, actorId);
    await db.insert(orgAuditLogs).values({
      organizationId: orgId,
      actorId,
      actorLabel,
      action,
      targetEmail: extra?.targetEmail,
      targetUserId: extra?.targetUserId,
      // Who really acted when support is logged in as the user (#1375).
      metadata: withImpersonator(extra?.metadata),
    });
  } catch (error) {
    // Uden for en transaktion: log og gå videre (mutationen er sket).
    // Inde i en transaktion: Postgres har allerede markeret tx'en som
    // fejlet, så commit afvises — mutationen rulles tilbage sammen med loggen.
    console.error("[org-audit] Failed to log:", error);
  }
}

// ─── Tidsposter ──────────────────────────────────────────────────────

/** Felter på en tidspost, hvis ændring skal kunne ses i hændelsesloggen. */
const TIME_ENTRY_AUDIT_FIELDS = [
  "hours",
  "date",
  "startTime",
  "endTime",
  "description",
  "projectId",
  "clientId",
  "activityTypeId",
  "approvalStatus",
] as const;

type AuditedTimeEntry = Pick<
  typeof timeEntries.$inferSelect,
  "id" | "userId" | (typeof TIME_ENTRY_AUDIT_FIELDS)[number]
>;

/** Kolonnerne herover, til `.returning()` og `columns` hvor rækken ikke hentes hel. */
export const TIME_ENTRY_AUDIT_COLUMNS = {
  id: timeEntries.id,
  userId: timeEntries.userId,
  hours: timeEntries.hours,
  date: timeEntries.date,
  startTime: timeEntries.startTime,
  endTime: timeEntries.endTime,
  description: timeEntries.description,
  projectId: timeEntries.projectId,
  clientId: timeEntries.clientId,
  activityTypeId: timeEntries.activityTypeId,
  approvalStatus: timeEntries.approvalStatus,
};

function auditedFields(entry: AuditedTimeEntry): Record<string, unknown> {
  // Numerisk normalisering: "8.00" og "8" må ikke give et falsk diff
  return {
    ...pickAuditFields(entry, TIME_ENTRY_AUDIT_FIELDS),
    hours: Number(entry.hours),
  };
}

const AUDIT_ROWS_PER_INSERT = 500;

type TimeEntryAuditContext = {
  /** Uden organisation findes der ingen hændelseslog; så sker der intet. */
  orgId: string | null | undefined;
  actorId: string;
  /** Hvad der ændrede posten, når det ikke er en redigering af selve posten. */
  reason?: string;
};

async function insertTimeEntryAudit(
  tx: AuditDb,
  orgId: string,
  actorId: string,
  rows: Array<{
    action: OrgAuditAction;
    targetUserId?: string;
    metadata: Record<string, unknown>;
  }>,
): Promise<void> {
  if (rows.length === 0) return;
  const actorLabel = await resolveUserLabel(tx, actorId);
  for (let i = 0; i < rows.length; i += AUDIT_ROWS_PER_INSERT) {
    await tx.insert(orgAuditLogs).values(
      rows.slice(i, i + AUDIT_ROWS_PER_INSERT).map((row) => ({
        organizationId: orgId,
        actorId,
        actorLabel,
        action: row.action,
        targetUserId: row.targetUserId,
        metadata: withImpersonator(row.metadata),
      })),
    );
  }
}

/**
 * Log rettelser af tidsposter: én række pr. post med før og efter. Kald med
 * den transaktion, der ændrer posterne. I modsætning til `logOrgAudit` kaster
 * den ved fejl, så en rettelse aldrig gemmes uden spor. En post, hvor intet
 * af det loggede er ændret, giver ingen række.
 */
export async function logTimeEntryUpdates(
  tx: AuditDb,
  { orgId, actorId, reason }: TimeEntryAuditContext,
  changes: ReadonlyArray<{
    before: AuditedTimeEntry;
    after: AuditedTimeEntry | undefined;
  }>,
): Promise<void> {
  if (!orgId) return;
  const rows = changes.flatMap(({ before, after }) => {
    if (!after) return [];
    const diff = auditDiff(auditedFields(before), auditedFields(after));
    if (Object.keys(diff).length === 0) return [];
    return [
      {
        action: "time_entry_updated" as const,
        targetUserId: before.userId,
        metadata: { entryId: before.id, diff, ...(reason && { reason }) },
      },
    ];
  });
  await insertTimeEntryAudit(tx, orgId, actorId, rows);
}

/** Som `logTimeEntryUpdates`, for poster der slettes: værdierne før gemmes. */
export async function logTimeEntryDeletions(
  tx: AuditDb,
  { orgId, actorId, reason }: TimeEntryAuditContext,
  entries: readonly AuditedTimeEntry[],
): Promise<void> {
  if (!orgId || entries.length === 0) return;
  const values = entries.map((entry) => ({
    entryId: entry.id,
    userId: entry.userId,
    ...auditedFields(entry),
  }));
  if (values.length === 1) {
    const [{ userId, ...entry }] = values;
    await insertTimeEntryAudit(tx, orgId, actorId, [
      {
        action: "time_entry_deleted",
        targetUserId: userId,
        metadata: { ...entry, ...(reason && { reason }) },
      },
    ]);
    return;
  }
  // En masse-sletning er én hændelse, delt op så rækken ikke bliver enorm
  const rows: Parameters<typeof insertTimeEntryAudit>[3] = [];
  for (let i = 0; i < values.length; i += AUDIT_ROWS_PER_INSERT) {
    const part = values.slice(i, i + AUDIT_ROWS_PER_INSERT);
    rows.push({
      action: "time_entries_bulk_deleted",
      metadata: {
        count: part.length,
        entries: part,
        ...(reason && { reason }),
      },
    });
  }
  await insertTimeEntryAudit(tx, orgId, actorId, rows);
}
