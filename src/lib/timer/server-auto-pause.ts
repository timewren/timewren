import { type SQL, sql } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { timerEvents } from "@/lib/db/schema";
import { publishTimerEvent } from "@/lib/realtime";
import { parseDbTimestamp, toUtcSql } from "@/lib/time/db-timestamp";
import {
  abandonedPredicate,
  CEILING_PAUSE_CAUSE,
  crossedCeilingSql,
  INACTIVE_PAUSE_CAUSE,
  lastSeenSql,
} from "./client-liveness";
import { buildTimerEventRow, type TimerEventInput } from "./events";
import { SERVER_AUTO_PAUSE_FROM, setSessionStatus } from "./sessions";

/**
 * Pause ved sidste livstegn, ikke ved cron-kørslen. En læser kan have
 * arbejdet op til fem minutter efter stemplet. Bevar session og metadata,
 * også når pausen giver 0 sekunder. Se docs/architecture/timer-sessions.md.
 */
export const SERVER_AUTO_PAUSE_REASON = "server_auto_pause";
const SERVER_AUTO_PAUSE_BATCH_LIMIT = 100;
/**
 * Trin 1: lås kandidaterne. Skriver en klient rækken (sync eller livstegn),
 * venter den på låsen, og trin 2 genberegner prædikatet på den nye række.
 */
export function buildLockAbandonedQuery(now: Date): SQL {
  return sql`SELECT id FROM timer_states
    WHERE ${abandonedPredicate("timer_states", now)}
    ORDER BY start_time
    LIMIT ${SERVER_AUTO_PAUSE_BATCH_LIMIT}
    FOR UPDATE`;
}

/**
 * Trin 2 (samme transaktion): pause de låste rækker med prædikatet i WHERE
 * igen, så en klient, der skrev rækken, mens trin 1 ventede, vinder. Rækkerne
 * er låst, så `old` er deres aktuelle værdier.
 */
export function buildServerAutoPauseQuery(now: Date, ids: string[]): SQL {
  const nowSql = sql`${toUtcSql(now)}::timestamp`;
  // Seneste livstegn, men aldrig efter nu
  const lastSeen = sql`LEAST(${nowSql}, ${lastSeenSql(sql.raw("timer_states"))})`;
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`UPDATE timer_states AS t SET
      is_running = false,
      start_time = NULL,
      elapsed_seconds = old.paused_seconds,
      base_seconds = old.paused_seconds,
      is_idle = false,
      idle_detected_at = NULL,
      last_synced_from = ${SERVER_AUTO_PAUSE_FROM},
      version = t.version + 1,
      updated_at = ${nowSql}
    FROM (
      SELECT id, user_id, organization_id, start_time, base_seconds,
        project_id, client_id, task_id, description, version,
        last_synced_at, last_synced_from, client_seen_at,
        auto_pause_after_minutes, current_session_id,
        ${lastSeen} AS paused_at,
        COALESCE(${crossedCeilingSql("timer_states", now)}, false) AS ceiling,
        COALESCE(base_seconds, 0) + GREATEST(0,
          floor(extract(epoch FROM (${lastSeen} - start_time))))::int
          AS paused_seconds
      FROM timer_states
      WHERE id IN (${idList})
    ) AS old
    WHERE t.id = old.id AND ${abandonedPredicate("t", now)}
    RETURNING old.user_id, old.organization_id, old.start_time,
      old.base_seconds, old.paused_seconds, old.paused_at, old.project_id,
      old.client_id, old.task_id, old.description,
      old.version AS version_before, t.version AS version_after,
      old.last_synced_at, old.last_synced_from, old.client_seen_at,
      old.auto_pause_after_minutes, old.current_session_id AS session_id,
      old.ceiling`;
}

export interface ServerPausedTimer {
  userId: string;
  organizationId: string | null;
  startTime: Date | null;
  baseSeconds: number;
  /** Tiden efter pausen: base + (seneste livstegn − start) */
  pausedSeconds: number;
  pausedAt: Date | null;
  projectId: string | null;
  clientId: string | null;
  taskId: string | null;
  /** Kun til realtime-beskeden — logges aldrig */
  description: string;
  versionBefore: number;
  versionAfter: number;
  lastSyncedAt: Date | null;
  lastSyncedFrom: string | null;
  clientSeenAt: Date | null;
  autoPauseAfterMinutes: number;
  sessionId: string | null;
  /** Pauset af loftet (runaway_timer), ikke af tavshed */
  ceiling: boolean;
}

function str(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

function int(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function ts(v: unknown): Date | null {
  return parseDbTimestamp(v as Date | string | null);
}

export function mapServerPausedTimer(
  r: Record<string, unknown>,
): ServerPausedTimer {
  return {
    userId: String(r.user_id),
    organizationId: str(r.organization_id),
    startTime: ts(r.start_time),
    baseSeconds: int(r.base_seconds),
    pausedSeconds: int(r.paused_seconds),
    pausedAt: ts(r.paused_at),
    projectId: str(r.project_id),
    clientId: str(r.client_id),
    taskId: str(r.task_id),
    description: str(r.description) ?? "",
    versionBefore: int(r.version_before),
    versionAfter: int(r.version_after),
    lastSyncedAt: ts(r.last_synced_at),
    lastSyncedFrom: str(r.last_synced_from),
    clientSeenAt: ts(r.client_seen_at),
    autoPauseAfterMinutes: int(r.auto_pause_after_minutes),
    sessionId: str(r.session_id),
    ceiling: r.ceiling === true || r.ceiling === "t",
  };
}

/** Den tid pausen IKKE talte med: fra seneste livstegn til nu. */
export function droppedSeconds(p: ServerPausedTimer, now: Date): number {
  if (!p.pausedAt) return 0;
  return Math.max(0, Math.floor((now.getTime() - p.pausedAt.getTime()) / 1000));
}

const hours = (seconds: number) => Math.round((seconds / 3600) * 10) / 10;

export function serverAutoPauseEventInput(
  p: ServerPausedTimer,
  now: Date,
): TimerEventInput {
  return {
    userId: p.userId,
    organizationId: p.organizationId,
    event: "pause",
    source: "cron",
    versionBefore: p.versionBefore,
    versionAfter: p.versionAfter,
    startTime: p.startTime,
    baseSeconds: p.pausedSeconds,
    projectId: p.projectId,
    clientId: p.clientId,
    detail: {
      reason: SERVER_AUTO_PAUSE_REASON,
      // Loftsreglen fritager kun en genoptagelse efter en loftspause
      cause: p.ceiling ? CEILING_PAUSE_CAUSE : INACTIVE_PAUSE_CAUSE,
      sessionId: p.sessionId ?? undefined,
      pausedAt: p.pausedAt?.toISOString() ?? null,
      pausedSeconds: p.pausedSeconds,
      trackedHours: hours(p.pausedSeconds),
      droppedHours: hours(droppedSeconds(p, now)),
      autoPauseAfterMinutes: p.autoPauseAfterMinutes,
      lastSyncedAt: p.lastSyncedAt?.toISOString() ?? null,
      lastSyncedFrom: p.lastSyncedFrom,
      clientSeenAt: p.clientSeenAt?.toISOString() ?? null,
    },
  };
}

type Db = Pick<typeof dbType, "transaction">;

/**
 * Pause forladte timere. Lås, pause, sessionsstatus og hændelse er én
 * transaktion: timerrækken er låst, til sessionen er pauset (en genoptagelse
 * låser rækken først og venter), og hændelsen dokumenterer pausen (mærket
 * for clearEmptyPausedRows er `last_synced_from` på rækken). Fejler noget, rulles batchet tilbage og prøves
 * i næste kørsel. Klienterne får besked efter commit.
 */
export async function pauseAbandonedTimers(
  db: Db,
  now: Date = new Date(),
): Promise<ServerPausedTimer[]> {
  const paused = await db.transaction(async (tx) => {
    const locked = (await tx.execute(
      buildLockAbandonedQuery(now),
    )) as unknown as Array<{ id: unknown }>;
    const ids = Array.from(locked, (r) => String(r.id));
    if (ids.length === 0) return [];
    const result = (await tx.execute(
      buildServerAutoPauseQuery(now, ids),
    )) as unknown as Record<string, unknown>[];
    const rows = Array.from(result, mapServerPausedTimer);
    for (const p of rows) {
      // Sessionen lever videre som pauset (samme id), som cron_park gør
      if (p.sessionId) {
        await setSessionStatus(tx, p.userId, p.sessionId, "paused");
      }
      await tx
        .insert(timerEvents)
        .values(buildTimerEventRow(serverAutoPauseEventInput(p, now)));
    }
    return rows;
  });
  for (const p of paused) {
    await publishTimerEvent(p.userId, p.organizationId, {
      userId: p.userId,
      type: "sync",
      isRunning: false,
      projectId: p.projectId,
      clientId: p.clientId,
      taskId: p.taskId,
      description: p.description,
      version: p.versionAfter,
    });
  }
  return paused;
}
