import { getRateForTimeEntry } from "@/lib/rates/resolve";
import { toRateDateKey } from "@/lib/rates/scheduled";

/**
 * Satsen på en rettet post. Den er stemplet, da arbejdet blev registreret, og
 * beholdes. Kun et nyt projekt eller en ny klient giver en ny sats, og en ny
 * dato gør, når satsen var hierarkiets for den gamle dato (planlagte
 * satsændringer); en manuel sats følger med posten. Satserne er postens ejers,
 * ikke den der retter. Bruges af web, browserudvidelsen og desktop-synk.
 */
export async function rateForEditedEntry(
  db: Parameters<typeof getRateForTimeEntry>[0],
  input: {
    orgId: string | null;
    existing: {
      userId: string;
      projectId: string | null;
      clientId: string | null;
      date: Date | string;
      billableRate: string | null;
      isBilled: boolean | null;
    };
    next: {
      projectId: string | null;
      clientId: string | null;
      /** Kunden på `next.projectId` */
      projectClientId: string | null;
      date: Date | string;
    };
  },
): Promise<string | null> {
  const { existing, next, orgId } = input;
  const rateAt = (date: Date | string) =>
    getRateForTimeEntry(
      db,
      existing.userId,
      next.projectId,
      next.clientId,
      orgId,
      date,
    );
  const targetChanged =
    next.projectId !== existing.projectId ||
    (next.clientId || next.projectClientId) !==
      (existing.clientId ?? next.projectClientId);
  if (targetChanged || existing.billableRate === null) return rateAt(next.date);
  // En faktureret post må ikke skifte sats fordi datoen rettes — beløbet står
  // allerede på en faktura.
  if (
    !existing.isBilled &&
    toRateDateKey(existing.date) !== toRateDateKey(next.date) &&
    Number(await rateAt(existing.date)) === Number(existing.billableRate)
  ) {
    return rateAt(next.date);
  }
  return existing.billableRate;
}
