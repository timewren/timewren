import { t } from "../i18n/core";
import { ApiError, isFinalRejection } from "../lib/api-error";
import { currentOwner } from "../lib/queue-owner";
import { WRITE_AHEAD_GRACE_MS } from "../lib/stop-save";
import {
  enqueuePersisted,
  type QueuedAction,
  releasePersisted,
  removePersisted,
  unblockPersisted,
  useOfflineStore,
} from "../stores/offlineStore";
import type { Organization } from "../types";
import { apiClient } from "./client";

async function getSelectedOrgId(): Promise<string | null> {
  const result = await chrome.storage.local.get(["selectedOrgId"]);
  return typeof result.selectedOrgId === "string" ? result.selectedOrgId : null;
}

/** Snapshot the org selected at queue time so replay targets the right tenant. */
async function withQueuedOrg(
  entry: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const orgId = await getSelectedOrgId();
  return orgId ? { ...entry, organizationId: orgId } : entry;
}

/**
 * Wrapper around apiClient that queues actions when offline
 */
export const offlineClient = {
  /**
   * Create a time entry - queues if offline
   */
  createTimeEntry: async (entry: {
    projectId?: string;
    clientId?: string;
    hours: number;
    description: string;
    date: string;
    startTime?: string;
    endTime?: string;
    source?: "auto_track" | "api";
    prepaidPackageId?: string | null;
  }) => {
    // Idempotency key generated BEFORE the first attempt, so a queued retry of
    // a request that actually committed (response lost) reuses the SAME key
    // and the server dedupes instead of inserting a duplicate entry.
    const payload = await withQueuedOrg({
      ...entry,
      clientEntryId: crypto.randomUUID(),
    });
    const { isOnline } = useOfflineStore.getState();

    // Write-ahead som ved timerstop: posten ligger i storage, før nettet
    // røres, så den overlever, at vinduet lukkes midt i det hele.
    let ids: string[] = [];
    try {
      ids = await enqueuePersisted([
        {
          type: "createTimeEntry",
          payload,
          notBefore: isOnline
            ? new Date(Date.now() + WRITE_AHEAD_GRACE_MS).toISOString()
            : null,
        },
      ]);
    } catch (error) {
      console.error("Failed to save offline queue:", error);
      if (!isOnline) throw new Error(t("quick.saveFailed"));
    }
    const queued = { id: `offline-${Date.now()}`, queued: true as const };
    if (!isOnline) return queued;

    try {
      const saved = await apiClient.createTimeEntry(
        payload as Parameters<typeof apiClient.createTimeEntry>[0],
      );
      await removePersisted(ids).catch(() => {});
      return saved;
    } catch (error) {
      if (isFinalRejection(error)) {
        // Intet er gemt, og formularen har stadig teksten.
        await removePersisted(ids).catch(() => {});
        throw error;
      }
      if (ids.length === 0) throw error;
      // Timeout, netværk, 5xx eller udløbet login: posten KAN være gemt. Et
      // nyt tryk på Gem ville give en ny nøgle og dermed en dublet.
      if (isNetworkError(error)) useOfflineStore.getState().setOnline(false);
      await releasePersisted(ids).catch(() => {});
      return queued;
    }
  },

  /**
   * Update timer state - queues if offline
   */
  updateTimerState: async (state: Record<string, unknown>) => {
    const { isOnline, addToQueue } = useOfflineStore.getState();

    if (!isOnline) {
      addToQueue({
        type: "updateTimerState",
        payload: state,
      });
      return { queued: true };
    }

    try {
      return await apiClient.updateTimerState(state);
    } catch (error) {
      if (isNetworkError(error)) {
        useOfflineStore.getState().setOnline(false);
        addToQueue({
          type: "updateTimerState",
          payload: state,
        });
        return { queued: true };
      }
      throw error;
    }
  },
};

/** Kontoens organisationer fra serveren, eller null, hvis svaret ikke kom. */
async function fetchOrganizations(): Promise<Organization[] | null> {
  const { extensionToken: token } = await chrome.storage.local.get([
    "extensionToken",
  ]);
  if (typeof token !== "string" || !token) return null;
  try {
    const orgs: unknown = await apiClient.listOrganizations(token);
    return Array.isArray(orgs) ? orgs : null;
  } catch {
    return null;
  }
}

/**
 * "Prøv igen" på en standset post. Kun serverens egen liste kan sige, om
 * postens organisation er på kontoen. Uden den bliver posten stående. Er
 * organisationen der ikke, flyttes posten ikke: `moveTo` er den, brugeren skal
 * sige ja til.
 */
export async function retryBlocked(
  item: QueuedAction,
): Promise<"queued" | "orgsUnknown" | { moveTo: Organization }> {
  const owner = await currentOwner();
  if (item.blocked?.reason === "check") {
    const orgs = await fetchOrganizations();
    // Skiftet konto imens: listen er ikke denne kontos.
    if (!orgs || (await currentOwner())?.token !== owner?.token) {
      return "orgsUnknown";
    }
    const own = item.payload.organizationId;
    if (!orgs.some((o) => o.id === own)) {
      const selected = await getSelectedOrgId();
      const moveTo = orgs.find((o) => o.id === selected) ?? orgs[0];
      if (moveTo) return { moveTo };
      // Ingen organisationer: kun en post uden organisation er det rigtige sted
      if (own) return "orgsUnknown";
    }
  }
  await unblockPersisted(item.id, owner);
  return "queued";
}

/** Brugeren har set, hvilken organisation posten ender i, og sagt ja. */
export async function moveBlocked(
  item: QueuedAction,
  organizationId: string,
): Promise<void> {
  await unblockPersisted(item.id, await currentOwner(), organizationId);
}

function isNetworkError(error: unknown): boolean {
  if (error instanceof ApiError && error.kind === "network") return true;
  if (error instanceof TypeError && error.message.includes("fetch")) {
    return true;
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      msg.includes("network") ||
      msg.includes("failed to fetch") ||
      msg.includes("net::err")
    );
  }
  return false;
}
