import { readLegacyStatisticsChoice } from "@/lib/consent";
import { hasStatisticsMarker } from "@/lib/marketing/signup-refs";

const KEY = "tt_statistics";
export const STATISTICS_UPDATED = "statistics-preference-updated";

function sharedDomain(host: string) {
  const match = /^(?:(?:www|app)\.)?(timetrack\.dk|timewren\.com)$/.exec(host);
  return match ? `; domain=.${match[1]}` : "";
}

function readStatisticsCookie() {
  const value = document.cookie
    .split(/;\s*/)
    .find((part) => part.startsWith(`${KEY}=`))
    ?.slice(KEY.length + 1);
  return value === "off" || value === "on" ? value : undefined;
}

export function statisticsEnabled() {
  try {
    const choice = readStatisticsCookie() ?? localStorage.getItem(KEY);
    if (choice === "off" || choice === "on") return choice === "on";
    const legacy = readLegacyStatisticsChoice();
    // An old refusal in a different origin's local storage cannot be read
    // here. Do not send an app signup with an unknown statistics choice,
    // unless the signup link says that statistics were allowed there.
    return (
      legacy ??
      (!location.hostname.startsWith("app.") ||
        hasStatisticsMarker(location.search))
    );
  } catch {
    return false;
  }
}

export function setStatisticsEnabled(enabled: boolean) {
  const value = enabled ? "on" : "off";
  try {
    localStorage.setItem(KEY, value);
  } catch {}
  try {
    // This cookie stores only the visitor's choice and shares it with signup.
    // biome-ignore lint/suspicious/noDocumentCookie: Synchronous preference shared with app subdomain.
    document.cookie = `${KEY}=${value}; path=/; max-age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}${sharedDomain(location.hostname)}`;
  } catch {}
  window.dispatchEvent(new Event(STATISTICS_UPDATED));
}

// Older visits can have a refusal only in origin-local storage. Publish it
// before loading any tracker, so later navigation to signup also respects it.
export function shareLegacyStatisticsRefusal() {
  try {
    if (
      !readStatisticsCookie() &&
      localStorage.getItem(KEY) == null &&
      readLegacyStatisticsChoice() === false
    ) {
      setStatisticsEnabled(false);
    }
  } catch {}
}
