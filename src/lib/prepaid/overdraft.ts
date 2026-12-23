// Overtræk på klippekort (#93): et kort skylder aldrig timer, mens det har
// saldo. Reglen bor ét sted, så reversal, optankning, ændret total og
// fornyelse udligner ens.
//
// `prepaid_usage.overdraft_hours` er den del af en række, der ikke er dækket
// af kortets egen saldo. Ved fornyelse flytter gælden med til det nye kort som
// én modregnings-række; rækkerne på det gamle kort beholder deres andel, så en
// senere reversal ved, hvad den skal give tilbage på det nye kort.
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import type { db as DbClient } from "@/lib/db";
import { prepaidPackages, prepaidUsage } from "@/lib/db/schema";
import { roundPrepaidHours } from "./hours";

type Tx = Parameters<Parameters<typeof DbClient.transaction>[0]>[0];
type PackageRow = typeof prepaidPackages.$inferSelect;

export const CARRIED_OVERDRAFT_DESCRIPTION =
  "Modregnet overtræk fra forrige periode";

const num = (value: string | null | undefined) =>
  roundPrepaidHours(Number(value ?? 0));

/** Timer af gælden, saldoen kan dække, og hvad der står tilbage. */
export function netOverdraft(remaining: number, overdraft: number) {
  const settled = roundPrepaidHours(
    Math.min(Math.max(0, remaining), Math.max(0, overdraft)),
  );
  return {
    settled,
    remaining: roundPrepaidHours(remaining - settled),
    overdraft: roundPrepaidHours(overdraft - settled),
  };
}

async function lockSuccessor(tx: Tx, packageId: string) {
  const successor = await tx.query.prepaidPackages.findFirst({
    where: eq(prepaidPackages.renewedFromId, packageId),
    columns: { id: true },
  });
  if (!successor) return null;
  const [row] = await tx
    .select()
    .from(prepaidPackages)
    .where(eq(prepaidPackages.id, successor.id))
    .for("no key update");
  return row ?? null;
}

async function findCarriedRow(tx: Tx, packageId: string) {
  return tx.query.prepaidUsage.findFirst({
    where: and(
      eq(prepaidUsage.prepaidPackageId, packageId),
      isNull(prepaidUsage.timeEntryId),
      eq(prepaidUsage.description, CARRIED_OVERDRAFT_DESCRIPTION),
    ),
    orderBy: asc(prepaidUsage.createdAt),
  });
}

async function uncoveredRows(tx: Tx, packageId: string) {
  return tx.query.prepaidUsage.findMany({
    where: and(
      eq(prepaidUsage.prepaidPackageId, packageId),
      gt(prepaidUsage.overdraftHours, "0"),
    ),
    orderBy: [asc(prepaidUsage.createdAt), asc(prepaidUsage.id)],
  });
}

const sumUncovered = (rows: { overdraftHours: string }[]) =>
  roundPrepaidHours(rows.reduce((sum, r) => sum + num(r.overdraftHours), 0));

/** Markér de ældste overtrukne timer som dækket af saldoen. */
async function coverOldestRows(tx: Tx, packageId: string, hours: number) {
  let left = hours;
  for (const row of await uncoveredRows(tx, packageId)) {
    if (left <= 0) return;
    const { settled, overdraft } = netOverdraft(left, num(row.overdraftHours));
    left = roundPrepaidHours(left - settled);
    await tx
      .update(prepaidUsage)
      .set({ overdraftHours: overdraft.toString() })
      .where(eq(prepaidUsage.id, row.id));
  }
}

async function writeBalance(
  tx: Tx,
  pkg: PackageRow,
  remaining: number,
  overdraft: number,
): Promise<PackageRow> {
  const total = num(pkg.totalHours);
  const capped = Math.min(total, Math.max(0, remaining));
  const [updated] = await tx
    .update(prepaidPackages)
    .set({
      remainingHours: capped.toString(),
      usedHours: roundPrepaidHours(total - capped).toString(),
      overdraftHours: Math.max(0, overdraft).toString(),
      updatedAt: new Date(),
    })
    .where(eq(prepaidPackages.id, pkg.id))
    .returning();
  return updated;
}

/**
 * Lad saldoen dække det, kortet skylder. Kortet skal være låst af kalderen.
 *
 * `freedHours` er timer, en reversal netop har lagt tilbage. Er kortet
 * fornyet, dækker de først den gæld, der blev flyttet til det nye kort, som så
 * får timerne igen.
 */
export async function settleOverdraft(
  tx: Tx,
  packageId: string,
  freedHours = 0,
): Promise<PackageRow | undefined> {
  let pkg = await tx.query.prepaidPackages.findFirst({
    where: eq(prepaidPackages.id, packageId),
  });
  if (!pkg) return undefined;

  const net = netOverdraft(num(pkg.remainingHours), num(pkg.overdraftHours));
  if (net.settled > 0) {
    await coverOldestRows(tx, packageId, net.settled);
    pkg = await writeBalance(tx, pkg, net.remaining, net.overdraft);
  }

  const available = Math.min(
    roundPrepaidHours(freedHours - net.settled),
    net.remaining,
  );
  if (available <= 0) return pkg;
  const carried = roundPrepaidHours(
    sumUncovered(await uncoveredRows(tx, packageId)) - net.overdraft,
  );
  const moved = Math.min(available, carried);
  if (moved > 0 && (await lockSuccessor(tx, packageId))) {
    await coverOldestRows(tx, packageId, moved);
    await refundCarriedOverdraft(tx, packageId, moved);
    pkg = await writeBalance(
      tx,
      pkg,
      roundPrepaidHours(net.remaining - moved),
      net.overdraft,
    );
  }
  return pkg;
}

/**
 * Giv op til `hours` tilbage på det kort, der overtog gælden ved fornyelsen.
 * Kaldes efter at rækkerne på det gamle kort er rettet: det nye kort beholder
 * altid nok til at dække den gæld, der stadig står på dem.
 */
export async function refundCarriedOverdraft(
  tx: Tx,
  fromPackageId: string,
  hours: number,
): Promise<void> {
  const next = await lockSuccessor(tx, fromPackageId);
  if (!next) return;
  const row = await findCarriedRow(tx, next.id);
  if (!row) return;
  const from = await tx.query.prepaidPackages.findFirst({
    where: eq(prepaidPackages.id, fromPackageId),
    columns: { overdraftHours: true },
  });
  const stillCarried = Math.max(
    0,
    sumUncovered(await uncoveredRows(tx, fromPackageId)) -
      num(from?.overdraftHours),
  );
  const refund = roundPrepaidHours(
    Math.min(hours, num(row.hoursUsed) - stillCarried),
  );
  if (refund <= 0) return;

  // Den del, det nye kort endnu skylder, falder væk før saldoen vokser
  const uncovered = Math.min(refund, num(row.overdraftHours));
  const toBalance = roundPrepaidHours(refund - uncovered);
  const ownDebt = Math.min(uncovered, num(next.overdraftHours));
  const newHours = roundPrepaidHours(num(row.hoursUsed) - refund);
  if (newHours > 0) {
    await tx
      .update(prepaidUsage)
      .set({
        hoursUsed: newHours.toString(),
        overdraftHours: roundPrepaidHours(
          num(row.overdraftHours) - uncovered,
        ).toString(),
        valueUsed: (newHours * Number(next.hourlyRate)).toFixed(2),
      })
      .where(eq(prepaidUsage.id, row.id));
  } else {
    await tx.delete(prepaidUsage).where(eq(prepaidUsage.id, row.id));
  }
  await writeBalance(
    tx,
    next,
    roundPrepaidHours(num(next.remainingHours) + toBalance),
    roundPrepaidHours(num(next.overdraftHours) - ownDebt),
  );
  // Resten er flyttet videre ved endnu en fornyelse
  const passedOn = roundPrepaidHours(uncovered - ownDebt);
  if (passedOn > 0) await refundCarriedOverdraft(tx, next.id, passedOn);
  await settleOverdraft(tx, next.id, toBalance);
  await tx
    .update(prepaidPackages)
    .set({ lowBalanceAlertSentAt: null })
    .where(eq(prepaidPackages.id, next.id));
}

/**
 * Nyt overtræk på et kort, der allerede er fornyet (en gammel post rettes):
 * gælden hører til på det nye kort, ligesom ved selve fornyelsen.
 * Returnerer de timer, der blev flyttet.
 */
export async function carryOverdraftForward(
  tx: Tx,
  fromPackageId: string,
  hours: number,
): Promise<number> {
  const next = await lockSuccessor(tx, fromPackageId);
  if (!next) return 0;
  const net = netOverdraft(num(next.remainingHours), hours);
  const passedOn =
    net.overdraft > 0
      ? await carryOverdraftForward(tx, next.id, net.overdraft)
      : 0;
  await writeBalance(
    tx,
    next,
    net.remaining,
    roundPrepaidHours(num(next.overdraftHours) + net.overdraft - passedOn),
  );
  const row = await findCarriedRow(tx, next.id);
  const hoursUsed = roundPrepaidHours(num(row?.hoursUsed) + hours);
  const values = {
    hoursUsed: hoursUsed.toString(),
    overdraftHours: roundPrepaidHours(
      num(row?.overdraftHours) + net.overdraft,
    ).toString(),
    valueUsed: (hoursUsed * Number(next.hourlyRate)).toFixed(2),
  };
  if (row) {
    await tx
      .update(prepaidUsage)
      .set(values)
      .where(eq(prepaidUsage.id, row.id));
  } else {
    await tx.insert(prepaidUsage).values({
      ...values,
      prepaidPackageId: next.id,
      timeEntryId: null,
      description: CARRIED_OVERDRAFT_DESCRIPTION,
    });
  }
  return hours;
}
