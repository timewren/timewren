// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOfflineQueueStore } from "@/stores/offlineQueueStore";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  session: null as null | { user: { id: string }; session: object },
  online: true,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}));
vi.mock("@/lib/query/cross-tab", () => ({ broadcastDataChange: () => {} }));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: h.session }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({ client: { time: { create: { mutate: h.create } } } }),
  },
}));
const { useOfflineQueueSync } = await import("../useOfflineQueueSync");
function Probe() {
  useOfflineQueueSync();
  return null;
}

let container: HTMLElement;
let root: Root;
const render = () => act(async () => root.render(createElement(Probe)));
const items = () => useOfflineQueueStore.getState().items;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.online = true;
  h.session = { user: { id: "u" }, session: {} };
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => h.online,
  });
  useOfflineQueueStore.setState({ items: [], ownerUserId: "u" });
  useOfflineQueueStore.getState().enqueue({
    kind: "time.create",
    opId: "a",
    entry: { description: "Work", date: "2026-12-21", hours: 1 },
  });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  useOfflineQueueStore.setState({ items: [], ownerUserId: null });
});

it("sends the item as soon as the user has signed in again", async () => {
  h.create
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error("expired"), { data: { code: "UNAUTHORIZED" } }),
    );
  await render();
  await vi.waitFor(() => expect(items()[0].loginRequired).toBe(true));
  h.session = null;
  await render();
  expect(h.create).toHaveBeenCalledTimes(1);

  h.session = { user: { id: "u" }, session: {} };
  await render();
  await vi.waitFor(() => expect(items()).toEqual([]));
  expect(h.create).toHaveBeenCalledTimes(2);
});

it("does not wait out the backoff when the connection returns", async () => {
  h.create.mockReset().mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await render();
  await vi.waitFor(() => expect(items()[0].attempts).toBe(1));
  useOfflineQueueStore.setState({
    items: [{ ...items()[0], nextAttemptAt: Date.now() + 300_000 }],
  });
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await vi.waitFor(() => expect(items()).toEqual([]));
});
