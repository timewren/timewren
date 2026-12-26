import { tr } from "@/i18n/server-text";
import type { EndpointErrorCode } from "./pinned-fetch";

const KEYS: Record<EndpointErrorCode, string> = {
  ESSRFBLOCKED: "blocked",
  EENDPOINTREDIRECT: "redirect",
  EENDPOINTRESPONSE: "invalidResponse",
  EENDPOINTTOOLARGE: "tooLarge",
};

/**
 * Forbindelsesfejlen fra pinnedFetch på brugerens sprog, eller null for alle
 * andre fejl. AI-SDK'erne pakker den ind (`cause`, `lastError`), så koden
 * ledes efter hele vejen ned.
 */
export async function endpointErrorMessage(
  error: unknown,
): Promise<string | null> {
  let current = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    const { code, cause, lastError } = current as {
      code?: string;
      cause?: unknown;
      lastError?: unknown;
    };
    if (code && Object.hasOwn(KEYS, code)) {
      return tr("serverErrors", `endpoint.${KEYS[code as EndpointErrorCode]}`);
    }
    current = lastError ?? cause;
  }
  return null;
}
