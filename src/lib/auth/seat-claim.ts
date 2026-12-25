/**
 * Pladser under en accept fra invitationens link. better-auth tjekker pladsen
 * i ét kald og opretter medlemmet i et andet, uden en fælles transaktion.
 * Indtil medlemmet findes, holder en kort række i `verification` pladsen, så
 * to samtidige ikke begge får den sidste.
 */
import { randomUUID } from "node:crypto";
import { and, eq, gt, ne } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { members, organizations, verifications } from "@/lib/db/schema";
import { resolveOrgSeatPolicy } from "@/lib/org-seats";

type Db = typeof dbType;

/** Afbrydes en accept, er pladsen fri igen efter så længe. */
const CLAIM_MS = 60_000;
const claimKey = (orgId: string) => `seat-claim:${orgId}`;

/**
 * Pladser, andre end brugeren har: medlemmer og dem, der er ved at blive det.
 * Kaldes, mens organisationen er låst.
 */
export async function countOtherSeats(
  tx: Pick<Db, "select">,
  orgId: string,
  userId: string,
): Promise<number> {
  const joined = await tx
    .select({ userId: members.userId })
    .from(members)
    .where(and(eq(members.organizationId, orgId), ne(members.userId, userId)));
  const joining = await tx
    .select({ userId: verifications.value })
    .from(verifications)
    .where(
      and(
        eq(verifications.identifier, claimKey(orgId)),
        gt(verifications.expiresAt, new Date()),
        ne(verifications.value, userId),
      ),
    );
  return new Set([...joined, ...joining].map((row) => row.userId)).size;
}

/** Hold en ledig plads til brugeren. False: organisationen er fuld. */
export async function claimSeat(
  db: Db,
  orgId: string,
  userId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .for("update");
    const { maxSeats } = await resolveOrgSeatPolicy(orgId, tx);
    if ((await countOtherSeats(tx, orgId, userId)) >= maxSeats) return false;
    await tx.insert(verifications).values({
      id: randomUUID(),
      identifier: claimKey(orgId),
      value: userId,
      expiresAt: new Date(Date.now() + CLAIM_MS),
    });
    return true;
  });
}

/** Medlemmet er oprettet og tæller selv. */
export async function releaseSeat(
  db: Pick<Db, "delete">,
  orgId: string,
  userId: string,
): Promise<void> {
  await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.identifier, claimKey(orgId)),
        eq(verifications.value, userId),
      ),
    );
}
