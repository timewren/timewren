import { eq } from "drizzle-orm";
import type { db as DbHandle } from "@/lib/db";
import { verifications } from "@/lib/db/schema";

/**
 * Ekstra pladser, der er betalt længere end planen, kan bruges på Gratis til
 * deres egen slutdato (#1683). De lægges oven i Gratis' egne pladser og giver
 * ikke andet fra den gamle plan.
 *
 * Retten er en tidsbegrænset række i `verification` pr. organisation, så
 * adgangstjekket aldrig spørger Alunta. Rækken udløber af sig selv, bruges kun
 * på Gratis og kan altid udledes igen af Aluntas data (`paid-seats-sync.ts`).
 */

type ReadDb = Pick<typeof DbHandle, "query">;

export const paidSeatsKey = (orgId: string) => `paid-seats:${orgId}`;

export interface PaidSeats {
  /** Pladsabonnementet hos Alunta. */
  uuid: string;
  quantity: number;
  endsAt: Date;
}

function parseSeats(value: string): PaidSeats[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((s) => {
      const endsAt = new Date(s?.endsAt);
      return typeof s?.uuid === "string" &&
        Number.isInteger(s.quantity) &&
        s.quantity > 0 &&
        !Number.isNaN(endsAt.getTime())
        ? [{ uuid: s.uuid, quantity: s.quantity as number, endsAt }]
        : [];
    });
  } catch {
    return [];
  }
}

/** Organisationens gemte ret til betalte ekstra pladser på Gratis. */
export async function loadPaidSeats(
  db: ReadDb,
  orgId: string,
): Promise<PaidSeats[]> {
  const row = await db.query.verifications.findFirst({
    where: eq(verifications.id, paidSeatsKey(orgId)),
    columns: { value: true },
  });
  return row ? parseSeats(row.value) : [];
}

/** Betalte ekstra pladser, der løber videre, når planen er slut. */
export async function paidSeatsAfterPlan(
  db: ReadDb,
  orgId: string | null | undefined,
  planEndsAt: Date | null,
): Promise<PaidSeats[]> {
  if (!orgId || !planEndsAt) return [];
  return (await loadPaidSeats(db, orgId)).filter((s) => s.endsAt > planEndsAt);
}

/** Betalte ekstra pladser, som organisationen kan bruge på Gratis lige nu. */
export async function paidSeatsOnFree(
  db: ReadDb,
  orgId: string,
  now: Date = new Date(),
): Promise<number> {
  return (await loadPaidSeats(db, orgId)).reduce(
    (sum, s) => (s.endsAt > now ? sum + s.quantity : sum),
    0,
  );
}
