import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api-error";

const storage = new Map<string, unknown>();
vi.stubGlobal("chrome", {
  storage: {
    local: {
      get: async (keys: string[]) =>
        Object.fromEntries(
          keys.filter((k) => storage.has(k)).map((k) => [k, storage.get(k)]),
        ),
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) storage.set(k, v);
      },
      remove: async (keys: string[]) => {
        for (const k of keys) storage.delete(k);
      },
    },
  },
});

const create = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ apiClient: { createTimeEntry: create } }));

const { offlineClient } = await import("./offlineClient");
const { useOfflineStore } = await import("../stores/offlineStore");
const { createQueryClient } = await import("../lib/query-client");

type Queued = {
  payload: Record<string, unknown>;
  notBefore?: string | null;
  owner?: { token: string; user: string | null } | null;
};
const queue = () => (storage.get("offlineQueue") as Queued[] | undefined) ?? [];
const ENTRY = { hours: 0.25, description: "Arbejde", date: "2027-01-02" };

beforeEach(() => {
  storage.clear();
  storage.set("extensionToken", "token-a");
  storage.set("cachedUser", { id: "user-a" });
  storage.set("selectedOrgId", "org-a");
  create.mockReset();
  useOfflineStore.setState({ isOnline: true, queue: [] });
  onlineManager.setOnline(true);
});

describe("hurtig registrering", () => {
  it("lægges i køen uden net, selvom vinduet lukkes bagefter", async () => {
    onlineManager.setOnline(false);
    useOfflineStore.setState({ isOnline: false });
    const mutation = new MutationObserver(createQueryClient(), {
      mutationFn: offlineClient.createTimeEntry,
    });
    void mutation.mutate(ENTRY);
    await vi.waitFor(() => expect(queue()).toHaveLength(1), 500);
    expect(create).not.toHaveBeenCalled();
    expect(queue()[0]).toMatchObject({
      payload: { ...ENTRY, organizationId: "org-a" },
      notBefore: null,
      owner: { user: "user-a" },
    });
  });

  it("ligger i køen, før kaldet sendes, og fjernes efter svaret", async () => {
    create.mockImplementation(async () => {
      expect(queue()).toHaveLength(1);
      expect(Date.parse(queue()[0].notBefore ?? "")).toBeGreaterThan(
        Date.now(),
      );
      return { id: "1", success: true };
    });
    expect(await offlineClient.createTimeEntry(ENTRY)).toMatchObject({
      id: "1",
    });
    expect(queue()).toEqual([]);
  });

  it.each([
    ["timeout", new ApiError("x", "timeout")],
    ["tabt net", new ApiError("x", "network")],
    ["504 fra proxyen", new ApiError("x", "http", 504)],
    ["udløbet login", new ApiError("x", "http", 401)],
    ["for gammel version", new ApiError("x", "http", 412, "CLIENT_TOO_OLD")],
  ])("bliver i køen med samme nøgle ved %s", async (_navn, error) => {
    create.mockRejectedValue(error);
    expect(await offlineClient.createTimeEntry(ENTRY)).toMatchObject({
      queued: true,
    });
    expect(queue()).toHaveLength(1);
    expect(queue()[0].notBefore).toBeNull();
    expect(queue()[0].payload.clientEntryId).toBe(
      create.mock.calls[0][0].clientEntryId,
    );
  });

  it("melder en afvisning til formularen og efterlader intet i køen", async () => {
    create.mockRejectedValue(new ApiError("Ugen er låst", "http", 403));
    await expect(offlineClient.createTimeEntry(ENTRY)).rejects.toThrow(
      "Ugen er låst",
    );
    expect(queue()).toEqual([]);
  });

  it("siger fejl, hvis posten ikke kunne gemmes lokalt", async () => {
    useOfflineStore.setState({ isOnline: false });
    const set = vi
      .spyOn(chrome.storage.local, "set")
      .mockRejectedValueOnce(new Error("QUOTA") as never);
    await expect(offlineClient.createTimeEntry(ENTRY)).rejects.toThrow();
    set.mockRestore();
  });
});
