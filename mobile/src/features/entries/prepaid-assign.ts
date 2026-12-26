import type { RouterOutputs } from '~/api/app-router';

/**
 * Klippekorttræk på valgte poster (`prepaid.bulkAssignEntries`): det
 * forventede træk før bekræftelsen og kvitteringen bagefter.
 *
 * Afrundingen er en kopi af web's `src/lib/prepaid/hours.ts`, så bekræftelsen
 * viser det, serveren faktisk trækker (paritetstesten sammenligner dem).
 */

const PREPAID_HOUR_SCALE = 100;

function roundPrepaidHours(hours: number): number {
  return Math.round((hours + Number.EPSILON) * PREPAID_HOUR_SCALE) / PREPAID_HOUR_SCALE;
}

function snap(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Trækket for én post efter kortets klipstørrelse (web's `normalizePrepaidDeductionHours`). */
export function normalizePrepaidDeductionHours(hours: number, clipSizeMinutes?: number | null): number {
  if (clipSizeMinutes && clipSizeMinutes > 0) {
    let clips = Math.ceil(snap((hours * 60) / clipSizeMinutes));
    // Posteringer gemmes i hundrededele: 0,67 t er to klip á 20 min, ikke tre.
    if (clips > 1 && roundPrepaidHours(((clips - 1) * clipSizeMinutes) / 60) >= roundPrepaidHours(hours))
      clips -= 1;
    return Math.ceil(snap((clips * clipSizeMinutes * PREPAID_HOUR_SCALE) / 60)) / PREPAID_HOUR_SCALE;
  }
  return roundPrepaidHours(hours);
}

type AssignEntry = { hours: string; prepaidPackageId?: string | null };

/**
 * Det forventede træk på kortet: hver post rundes op for sig (serveren trækker
 * post for post), og poster, der allerede ligger på kortet, trækkes ikke igen.
 */
export function expectedDeduction(entries: AssignEntry[], packageId: string, clipSizeMinutes?: number | null): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.prepaidPackageId === packageId)
      continue;
    total += normalizePrepaidDeductionHours(Number.parseFloat(entry.hours) || 0, clipSizeMinutes);
  }
  return roundPrepaidHours(total);
}

export type AssignResult = Pick<
  RouterOutputs['prepaid']['bulkAssignEntries'],
  'assigned' | 'alreadyOnPackage' | 'overflowed' | 'hoursDeducted' | 'remainingHours' | 'packageName'
>;

export type ReceiptPart
  = | { key: 'deducted'; hours: number; remaining: number | null }
    | { key: 'overflowed'; count: number }
    | { key: 'already'; count: number }
    | { key: 'nothing' };

/**
 * Hvad kvitteringen skal sige, ud fra serverens tal, ikke de valgte timer. Med
 * reglen «Fakturér» kan en post, kortet ikke dækker, blive fakturerbar i stedet
 * og trække 0 t; det må kvitteringen ikke kalde et træk.
 */
export function assignReceipt(result: AssignResult): { parts: ReceiptPart[]; warn: boolean } {
  const parts: ReceiptPart[] = [];
  if (result.hoursDeducted > 0 || result.assigned > 0)
    parts.push({ key: 'deducted', hours: result.hoursDeducted, remaining: result.remainingHours });
  if (result.overflowed > 0)
    parts.push({ key: 'overflowed', count: result.overflowed });
  if (result.alreadyOnPackage > 0)
    parts.push({ key: 'already', count: result.alreadyOnPackage });
  if (parts.length === 0)
    parts.push({ key: 'nothing' });
  return { parts, warn: result.overflowed > 0 || parts[0]?.key === 'nothing' };
}
