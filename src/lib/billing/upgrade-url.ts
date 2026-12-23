import { requestAppUrl } from "@/lib/brands/app-url";
import { getAppUrl } from "@/lib/config";
import { SUBSCRIPTION_PATH } from "./seat-limit";

/**
 * Absolut link til abonnementssiden, så klienter uden for web-appen (desktop,
 * API, MCP) kan vise det, når en plangrænse er nået (#1307). Følger kaldets
 * brand-host; uden for en request bruges appens egen URL.
 */
export async function upgradeUrl(): Promise<string> {
  let base: string;
  try {
    base = await requestAppUrl();
  } catch {
    base = getAppUrl();
  }
  return `${base}${SUBSCRIPTION_PATH}`;
}
