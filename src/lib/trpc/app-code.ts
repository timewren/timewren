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
  | "PREPAID_DEDUCTION_FAILED";

class AppCodeCause extends Error {
  constructor(readonly appCode: AppErrorCode) {
    super(appCode);
    this.name = "AppCodeCause";
  }
}

export function appCodeError(
  code: TRPC_ERROR_CODE_KEY,
  appCode: AppErrorCode,
  message: string,
): TRPCError {
  return new TRPCError({ code, message, cause: new AppCodeCause(appCode) });
}

export function appCodeOf(err: unknown): AppErrorCode | null {
  const cause = err instanceof Error ? err.cause : null;
  return cause instanceof Error && cause.name === "AppCodeCause"
    ? (cause as AppCodeCause).appCode
    : null;
}
