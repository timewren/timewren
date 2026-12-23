import type { db as dbType } from "@/lib/db";
import { getRateForTimeEntry } from "@/lib/rates/resolve";
import {
  getCostRateForMember,
  resolveInitialApprovalStatus,
} from "@/lib/trpc/routers/time";

/**
 * Det serveren stempler på en ny tidspost, uanset om den kommer fra kalenderen,
 * browserudvidelsen eller desktop-synk: timepris, kostpris og godkendelse, som
 * time.create. Uden stemplet blev posterne faktureret til 0. Med
 * `isBillable: false` er satsen null; bliver posten fakturerbar senere, får den
 * satsen dér. Rettede poster: se `rateForEditedEntry`.
 */
export async function newEntryStamps(
  db: typeof dbType,
  entry: {
    userId: string;
    orgId: string | null;
    projectId: string | null;
    clientId: string | null;
    date: Date | string;
    isBillable?: boolean;
  },
) {
  const { userId, orgId, projectId, clientId, date, isBillable } = entry;
  const [billableRate, costRate, approvalStatus] = await Promise.all([
    isBillable === false
      ? null
      : getRateForTimeEntry(db, userId, projectId, clientId, orgId, date),
    getCostRateForMember(db, userId, orgId),
    resolveInitialApprovalStatus(db, userId, clientId, projectId),
  ]);
  return { billableRate, costRate, approvalStatus };
}
