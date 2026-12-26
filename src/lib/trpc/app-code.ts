import { type TRPC_ERROR_CODE_KEY, TRPCError } from "@trpc/server";

/**
 * Sprogneutral markør på en TRPCError. Serverbeskeder er oversat til kaldets
 * sprog, så klienten må aldrig matche på teksten; errorFormatter lægger koden
 * i `data.appCode`.
 */
export type AppErrorCode =
  | "MODULE_DISABLED"
  | "PLAN_TIER_REQUIRED"
  | "COMPANY_PROFILE_REQUIRED"
  /** Et stop med eksplicit sluttidspunkt blev afvist (timeren kører videre) */
  | "STOP_END_REJECTED"
  // Klippekortet kan ikke tage trækket (tomt, udløbet, inaktivt, anden
  // kunde, ukendt kort). Udvidelsen gemmer så tiden uden kort (#1320).
  | "PREPAID_DEDUCTION_FAILED"
  // Planens kundeloft er nået. Fejlen bærer `upgradeUrl` (#1307).
  | "PLAN_LIMIT_REACHED"
  // En fakturalinje mangler en pris, så fakturaen udstedes, sendes og
  // eksporteres ikke. Fejlen bærer linjerne (`missingPriceLines`).
  | "INVOICE_PRICE_MISSING";

/** En linje, der mangler en pris eller en bekræftet pris på 0. */
export interface MissingPriceLine {
  /** null, når fakturaen endnu ingen gemte linjer har. */
  lineId: string | null;
  timeEntryId: string | null;
  description: string;
  /** Timer med to decimaler. */
  quantity: string;
}

class AppCodeCause extends Error {
  constructor(
    readonly appCode: AppErrorCode,
    readonly upgradeUrl?: string,
    readonly missingPriceLines?: MissingPriceLine[],
  ) {
    super(appCode);
    this.name = "AppCodeCause";
  }
}

export function appCodeError(
  code: TRPC_ERROR_CODE_KEY,
  appCode: AppErrorCode,
  message: string,
  upgradeUrl?: string,
): TRPCError {
  return new TRPCError({
    code,
    message,
    cause: new AppCodeCause(appCode, upgradeUrl),
  });
}

/**
 * BAD_REQUEST og ikke CONFLICT: desktop-appen prøver selv CONFLICT igen, og
 * svaret bliver det samme, til nogen har sat en pris.
 */
export function priceMissingError(
  message: string,
  lines: MissingPriceLine[],
): TRPCError {
  return new TRPCError({
    code: "BAD_REQUEST",
    message,
    cause: new AppCodeCause("INVOICE_PRICE_MISSING", undefined, lines),
  });
}

function appCodeCause(err: unknown): AppCodeCause | null {
  const cause = err instanceof Error ? err.cause : null;
  return cause instanceof Error && cause.name === "AppCodeCause"
    ? (cause as AppCodeCause)
    : null;
}

export function appCodeOf(err: unknown): AppErrorCode | null {
  return appCodeCause(err)?.appCode ?? null;
}

/** Link til abonnementssiden på fejl fra en plangrænse, ellers null. */
export function upgradeUrlOf(err: unknown): string | null {
  return appCodeCause(err)?.upgradeUrl ?? null;
}

/** Linjerne på en INVOICE_PRICE_MISSING, ellers null. */
export function missingPriceLinesOf(err: unknown): MissingPriceLine[] | null {
  return appCodeCause(err)?.missingPriceLines ?? null;
}
