/**
 * Klippekort og månedsbudget i realtid på timeren.
 *
 * Saldoen trækkes først, når timeren gemmes. Mens den kører, viser baren
 * "0:24 tilbage på klippekortet", talt ned med timerens tid, og advarer
 * før kortet eller budgettet er brugt (`low`) og igen, når det er overskredet
 * (`over`). Grænsen for `low` er 15 min eller 10 % af kortet/budgettet,
 * hvad der er størst, så et stort kort ikke først advarer i sidste øjeblik.
 */
export const LOW_BALANCE_MIN_HOURS = 0.25;
export const LOW_BALANCE_SHARE = 0.1;

export type BalanceLevel = "ok" | "low" | "over";

export interface LiveBalance {
  /** Timer tilbage, når timerens tid er trukket fra (negativ = over) */
  remainingHours: number;
  level: BalanceLevel;
}

export function liveBalance(
  remainingHours: number,
  totalHours: number,
  elapsedSeconds: number,
): LiveBalance {
  const live = remainingHours - Math.max(0, elapsedSeconds) / 3600;
  const lowAt = Math.max(LOW_BALANCE_MIN_HOURS, totalHours * LOW_BALANCE_SHARE);
  const level: BalanceLevel = live < 0 ? "over" : live <= lowAt ? "low" : "ok";
  return { remainingHours: Math.round(live * 1000) / 1000, level };
}
