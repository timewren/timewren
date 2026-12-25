// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A stop that is saved but not confirmed survives a reload and is sent by the
 * real useOfflineQueueSync. Only the tRPC client and the login are replaced.
 */
const h = vi.hoisted(() => ({ confirm: vi.fn(), userId: "user-1" }));

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}));
vi.mock("@/lib/query/cross-tab", () => ({ broadcastDataChange: () => {} }));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: h.userId }, session: {} } }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({
      client: { timerSync: { confirmStop: { mutate: h.confirm } } },
    }),
  },
}));

const STOP = {
  version: 6,
  sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  stopId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};
const lostCall = () => Promise.reject(new TypeError("Failed to fetch"));

function Probe({ useSync }: { useSync: () => unknown }) {
  useSync();
  return null;
}

/** A page load: fresh modules on the same localStorage. */
async function loadPage() {
  vi.resetModules();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const store = await import("@/stores/offlineQueueStore");
  const { useOfflineQueueSync } = await import("../useOfflineQueueSync");
  const root = createRoot(document.createElement("div"));
  return {
    ...store,
    items: () => store.useOfflineQueueStore.getState().items,
    open: () =>
      act(async () =>
        root.render(createElement(Probe, { useSync: useOfflineQueueSync })),
      ),
    close: () => act(async () => root.unmount()),
  };
}

describe("useOfflineQueueSync: a stop that is not confirmed", () => {
  let page: Awaited<ReturnType<typeof loadPage>>;

  beforeEach(async () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    h.userId = "user-1";
    h.confirm.mockReset().mockResolvedValue({ success: true, version: 7 });
    page = await loadPage();
    page.useOfflineQueueStore.getState().adoptOwner("user-1");
  });
  afterEach(() => page.close());

  it("is sent after a reload, with the same session and stop id", async () => {
    await expect(page.sendStopConfirm(STOP, lostCall)).rejects.toThrow();
    page = await loadPage();
    expect(page.items()).toHaveLength(1);
    await page.open();
    await vi.waitFor(() => expect(page.items()).toEqual([]));
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.confirm.mock.calls[0][0]).toEqual({ ...STOP, source: "web" });
  });

  it("is sent when the page was closed before the answer", async () => {
    void page.sendStopConfirm(STOP, () => new Promise(() => {}));
    page = await loadPage();
    await page.open();
    await vi.waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
  });

  it("is sent when the connection returns", async () => {
    await page.open();
    h.confirm.mockImplementation(lostCall);
    await expect(page.sendStopConfirm(STOP, lostCall)).rejects.toThrow();
    h.confirm.mockResolvedValue({ success: false, reason: "not_stopping" });
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(page.items()).toEqual([]));
  });

  it("is not sent twice while the first call is under way", async () => {
    await page.open();
    let answer: (v: unknown) => void = () => {};
    const sent = page.sendStopConfirm(
      STOP,
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer({ success: true });
    await sent;
    expect(page.items()).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("is never sent by another account in the same browser", async () => {
    await expect(page.sendStopConfirm(STOP, lostCall)).rejects.toThrow();
    h.userId = "user-2";
    page = await loadPage();
    await page.open();
    await vi.waitFor(() => expect(page.items()).toEqual([]));
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("is left alone when another account takes over while the queue waits", async () => {
    // Another tab holds the queue's lock
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let replay: Promise<void> | undefined;
    vi.spyOn(navigator, "locks", "get").mockReturnValue({
      request: (_name: string, run: () => Promise<void>) => {
        replay = held.then(run);
        return replay;
      },
    } as unknown as LockManager);
    try {
      await expect(page.sendStopConfirm(STOP, lostCall)).rejects.toThrow();
      await page.open();
      expect(replay).toBeDefined();
      // Meanwhile user-2 signs in there and stores a stop
      const other = await loadPage();
      other.useOfflineQueueStore.getState().adoptOwner("user-2");
      await expect(other.sendStopConfirm(STOP, lostCall)).rejects.toThrow();
      other.useOfflineQueueStore.getState().retryNow();
      release();
      await replay;
      expect(page.useOfflineQueueStore.getState().ownerUserId).toBe("user-2");
      expect(page.items()).toHaveLength(1);
      expect(h.confirm).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
