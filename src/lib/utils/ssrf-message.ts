import { tr } from "@/i18n/server-text";
import type { SsrfError } from "./ssrf-protection";

/** SSRF-fejlen på brugerens sprog */
export function ssrfMessage(error: SsrfError): Promise<string> {
  return tr("serverErrors", `ssrf.${error}`);
}
