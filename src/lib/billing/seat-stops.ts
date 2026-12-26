import { eq } from "drizzle-orm";
import type { AluntaSubscription } from "@/lib/alunta";
import type { db as DbHandle } from "@/lib/db";
import { verifications } from "@/lib/db/schema";

/**
 * Spor af, at kunden selv stoppede et pladsabonnement her i appen (#1683).
 * Alunta kan ikke vise, om pladser blev opsagt sammen med planen, af support
 * eller fordi de blev erstattet. Kun med sporet må de genoptages.
 *
 * Ligger i `verification`, der allerede har udløb: én række pr. tilkøb, samlet
 * under planens id. Skifter kunden plan, gælder sporet ikke længere. Værdien
 * ender på organisationens id (ellers brugerens), så sporet kan slettes sammen
 * med organisationen eller kontoen, også efter et planskift
 * (ORG_DATA_DELETION_SQL i account-deletion.ts).
 */

export type SeatStopDb = Pick<typeof DbHandle, "insert" | "delete">;

export interface SeatStop {
  /** Opsagt i samme ombæring som planen. */
  withPlan: boolean;
  /** Slutdatoen, Alunta gav ved opsigelsen. */
  endsAt: Date;
}

/** Spor pr. pladsabonnement. */
export type SeatStops = Map<string, SeatStop>;

const PREFIX = "seat-stop:";
const WITH_PLAN = "with-plan";

export async function recordSeatStop(
  db: SeatStopDb,
  owner: { userId: string; organizationId: string | null },
  planUuid: string,
  seat: AluntaSubscription,
  withPlan: boolean,
): Promise<void> {
  if (!seat.end_date) return;
  const row = {
    identifier: PREFIX + planUuid,
    value: `${withPlan ? WITH_PLAN : "seats-only"}:${owner.organizationId ?? owner.userId}`,
    expiresAt: new Date(seat.end_date),
    updatedAt: new Date(),
  };
  await db
    .insert(verifications)
    .values({ id: PREFIX + seat.uuid, ...row })
    .onConflictDoUpdate({ target: verifications.id, set: row });
}

export async function clearSeatStop(
  db: SeatStopDb,
  seatUuid: string,
): Promise<void> {
  await db.delete(verifications).where(eq(verifications.id, PREFIX + seatUuid));
}

export async function loadSeatStops(
  db: Pick<typeof DbHandle, "query">,
  planUuid: string | null,
): Promise<SeatStops> {
  if (!planUuid) return new Map();
  const rows = await db.query.verifications.findMany({
    where: eq(verifications.identifier, PREFIX + planUuid),
  });
  return new Map(
    rows.map((r) => [
      r.id.slice(PREFIX.length),
      { withPlan: r.value.startsWith(`${WITH_PLAN}:`), endsAt: r.expiresAt },
    ]),
  );
}
