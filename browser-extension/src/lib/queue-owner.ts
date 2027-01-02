/**
 * Hvem en post i offline-køen hører til, og om den må sendes nu.
 *
 * Køen bliver liggende, når brugeren logger ud eller logger ind som en anden,
 * og serveren gemmer i kontoens primære organisation, hvis den sendte ikke
 * findes dér. Derfor afgøres det her, før noget sendes.
 */

export interface QueueOwner {
  /** Kort hash af det token, der var aktivt, da posten blev lagt i køen. */
  token: string;
  /** Brugerens id, når det var kendt (samme konto med et nyt token). */
  user: string | null;
}

/** Hvorfor en post ligger stille i køen. */
export type QueueBlock =
  /** Hører til en anden konto; `token` er kontoen, der blev tjekket mod. */
  | { reason: "account"; token: string }
  /** Kontoen eller organisationen kan ikke afgøres; brugeren skal se efter. */
  | { reason: "check" }
  /** Serveren sagde nej; intet er gemt. */
  | { reason: "rejected"; message: string };

interface GatedAction {
  type: string;
  payload: Record<string, unknown>;
  group?: string | null;
  owner?: QueueOwner | null;
  blocked?: QueueBlock | null;
}

export async function tokenTag(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Den konto, udvidelsen er logget ind på lige nu. */
export async function currentOwner(): Promise<QueueOwner | null> {
  const stored = await chrome.storage.local.get([
    "extensionToken",
    "cachedUser",
  ]);
  const token = stored.extensionToken;
  if (typeof token !== "string" || !token) return null;
  const id = (stored.cachedUser as { id?: unknown } | undefined)?.id;
  return {
    token: await tokenTag(token),
    user: typeof id === "string" ? id : null,
  };
}

/**
 * En registrering, der kun findes i køen. Et gem fra et timerstop (`group`)
 * har også sin tid på serverens timer og følger stoppets egne regler.
 */
export function isSingleEntry(action: GatedAction): boolean {
  return action.type === "createTimeEntry" && !action.group;
}

/** Venter på brugeren og sendes ikke af sig selv. */
export function needsUser(action: { blocked?: QueueBlock | null }): boolean {
  const reason = action.blocked?.reason;
  return reason === "rejected" || reason === "check";
}

/** Skal kontoens bruger-id slås op, før posten kan afgøres? */
export function needsUserLookup(action: GatedAction, token: string): boolean {
  return !!action.owner?.user && action.owner.token !== token;
}

export function replayGate(
  action: GatedAction,
  account: { token: string; user: string | null; orgIds: readonly string[] },
): "send" | "account" | "check" {
  const single = isSingleEntry(action);
  const { owner } = action;
  // Poster fra 2.9.1 og ældre har ingen ejer.
  if (!owner) return single ? "check" : "send";
  if (owner.token !== account.token) {
    if (!owner.user) return single ? "check" : "account";
    if (owner.user !== account.user) return "account";
  }
  const org = action.payload.organizationId;
  if (single && typeof org === "string" && !account.orgIds.includes(org)) {
    return "check";
  }
  return "send";
}
