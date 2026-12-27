import { eq } from "drizzle-orm";
import {
  loadPaidSeats,
  type PaidSeats,
  paidSeatsKey,
} from "@/lib/billing/paid-seats-on-free";
import {
  loadSeatAddOns,
  missingFrom,
  type SeatAddOnOwner,
  type SeatAddOns,
  stillPaidFor,
  usableAfterPlan,
} from "@/lib/billing/seat-addons";
import type { db as DbHandle } from "@/lib/db";
import { verifications } from "@/lib/db/schema";

type Db = typeof DbHandle;

export type PaidSeatsResult = "granted" | "none" | "unclear";

async function storePaidSeats(
  db: Db,
  orgId: string,
  seats: PaidSeats[],
  now: Date,
): Promise<void> {
  const id = paidSeatsKey(orgId);
  if (seats.length === 0) {
    await db.delete(verifications).where(eq(verifications.id, id));
    return;
  }
  const row = {
    value: JSON.stringify(seats),
    expiresAt: new Date(Math.max(...seats.map((s) => s.endsAt.getTime()))),
    updatedAt: now,
  };
  await db
    .insert(verifications)
    .values({ id, identifier: id, ...row })
    .onConflictDoUpdate({ target: verifications.id, set: row });
}

/**
 * Gem, hvilke betalte pladser der løber videre efter planen. Er svaret fra
 * Alunta ikke entydigt, gives intet nyt, og en ret, der allerede er givet,
 * bliver stående. Kaster, hvis et opslag hos Alunta fejler.
 */
export async function syncPaidSeatsOnFree(
  db: Db,
  owner: SeatAddOnOwner,
  loaded?: SeatAddOns,
  now: Date = new Date(),
): Promise<PaidSeatsResult> {
  const addOns = loaded ?? (await loadSeatAddOns(db, owner, now));
  const orgId = owner.organizationId;
  const given = orgId ? await loadPaidSeats(db, orgId) : [];
  const seats = await usableAfterPlan(owner, addOns, given, now);
  const kept = seats
    ? missingFrom(addOns, given, now)
    : await stillPaidFor(owner, addOns, given, now);
  const next = [...(seats ?? []), ...kept];
  if (orgId && JSON.stringify(next) !== JSON.stringify(given)) {
    await storePaidSeats(db, orgId, next, now);
  }
  if (seats === null || kept.length > 0) return "unclear";
  return seats.length === 0 ? "none" : "granted";
}

/**
 * Som `syncPaidSeatsOnFree`, men en fejl standser aldrig kalderen. Den daglige
 * afstemning (`seat-reconciliation`) prøver igen.
 */
export async function trySyncPaidSeatsOnFree(
  db: Db,
  owner: SeatAddOnOwner,
  loaded?: SeatAddOns,
): Promise<void> {
  try {
    await syncPaidSeatsOnFree(db, owner, loaded);
  } catch {
    console.error(
      `[Paid seats] Kunne ikke gemme betalte pladser for række ${owner.id}; den daglige afstemning prøver igen`,
    );
  }
}
