/** Stedet i appen, der meldte fejlen. */
const ERROR_SOURCES = [
  'apple-deletion',
  'drain',
  'error-screen',
  'mutation',
  'query',
  'timer-recovery',
  'timer-stop',
] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];

const TRPC_CODES = new Set([
  'PARSE_ERROR',
  'BAD_REQUEST',
  'INTERNAL_SERVER_ERROR',
  'NOT_IMPLEMENTED',
  'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE',
  'GATEWAY_TIMEOUT',
  'UNAUTHORIZED',
  'PAYMENT_REQUIRED',
  'FORBIDDEN',
  'NOT_FOUND',
  'METHOD_NOT_SUPPORTED',
  'TIMEOUT',
  'CONFLICT',
  'PRECONDITION_FAILED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'UNPROCESSABLE_CONTENT',
  'PRECONDITION_REQUIRED',
  'TOO_MANY_REQUESTS',
  'CLIENT_CLOSED_REQUEST',
]);
const NUMBERED_CODE = /^(?:HTTP_[1-5]\d{2}|STORE_\d{1,2})$/;

export function isErrorSource(value: unknown): value is ErrorSource {
  return ERROR_SOURCES.includes(value as ErrorSource);
}

export function isErrorCode(value: unknown): value is string {
  return typeof value === 'string' && (TRPC_CODES.has(value) || NUMBERED_CODE.test(value));
}

/**
 * En fast fejlkode uden fejltekst: tRPC's kode, et HTTP-svar (`HTTP_500`) eller RevenueCats
 * nummer (`STORE_23`). Ukendte fejl har ingen kode.
 */
export function errorCode(error: unknown): string | undefined {
  if (!isRecord(error))
    return undefined;
  try {
    const data = isRecord(error.data) ? error.data : {};
    const store = 'underlyingErrorMessage' in error
      || (isRecord(error.userInfo) && 'underlyingErrorMessage' in error.userInfo);
    const candidates = [data.code, store && `STORE_${error.code}`, `HTTP_${data.httpStatus ?? error.status}`];
    return candidates.find(isErrorCode);
  }
  catch {
    // Kaldes i catch-blokke: et fejlobjekt, der ikke kan læses, må ikke give en ny fejl.
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
