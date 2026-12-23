// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueItem, QueueOp } from "@/lib/offline/queue";

// Two copies of the store on one localStorage, as two tabs. No storage events
// are delivered: that is a tab the browser has frozen.
async function openTab() {
  vi.resetModules();
  const { useOfflineQueueStore } = await import("../offlineQueueStore");
  const tab = () => useOfflineQueueStore.getState();
  return { tab, ids: () => tab().items.map((i) => i.opId) };
}
const create = (opId: string): QueueOp => ({
  kind: "time.create",
  opId,
  entry: { description: opId, date: "2026-12-21", hours: 1 },
});
const KEY = "timetrack-offline-queue";
const legacyItem = (opId: string): QueueItem => ({
  ...create(opId),
  createdAt: 1,
  attempts: 0,
  lastError: null,
  nextAttemptAt: 0,
  failed: false,
});
const saveLegacy = (...ids: string[]) =>
  localStorage.setItem(
    KEY,
    JSON.stringify({
      state: { items: ids.map(legacyItem), ownerUserId: "u" },
      version: 0,
    }),
  );

beforeEach(() => localStorage.clear());

describe("offline queue across tabs", () => {
  it("keeps an entry when another tab writes a version number", async () => {
    const a = await openTab();
    const b = await openTab();
    a.tab().enqueue(create("a"));
    b.tab().setKnownServerRow(7, null);
    expect((await openTab()).ids()).toEqual(["a"]);
  });

  it("keeps both tabs' entries, in the order they were made", async () => {
    const a = await openTab();
    const b = await openTab();
    // Uneven on purpose: tab B must read A's three before it numbers its own
    for (const id of ["1", "2", "3"]) a.tab().enqueue(create(id));
    b.tab().enqueue(create("4"));
    expect((await openTab()).ids()).toEqual(["1", "2", "3", "4"]);
    b.tab().reloadItems();
    expect(b.ids()).toEqual(["1", "2", "3", "4"]);
  });

  it("neither removes nor revives from a stale copy", async () => {
    const a = await openTab();
    a.tab().enqueue(create("sent"));
    const b = await openTab();
    a.tab().setItems([]);
    a.tab().enqueue(create("new"));
    // Tab B still remembers "sent" and has not heard of "new"
    b.tab().setItems([...b.tab().items]);
    expect((await openTab()).ids()).toEqual(["new"]);
  });

  it("keeps an item the browser has no room for", async () => {
    const { tab, ids } = await openTab();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota");
      });
    try {
      try {
        tab().enqueue(create("a"));
      } catch {
        // zustand's own persist may throw as before
      }
      tab().reloadItems();
      expect(ids()).toEqual(["a"]);
    } finally {
      full.mockRestore();
      error.mockRestore();
    }
  });

  it("empties the queue for another account only", async () => {
    const { tab, ids } = await openTab();
    tab().adoptOwner("u");
    tab().enqueue(create("a"));
    tab().adoptOwner("u");
    expect(ids()).toEqual(["a"]);
    tab().adoptOwner("other");
    expect((await openTab()).ids()).toEqual([]);
  });
});

describe("queue saved by the previous version", () => {
  it("is moved in order and survives another reload", async () => {
    saveLegacy("a", "b");
    const first = await openTab();
    expect(first.ids()).toEqual(["a", "b"]);
    expect(first.tab().ownerUserId).toBe("u");
    first.tab().enqueue(create("c"));
    expect((await openTab()).ids()).toEqual(["a", "b", "c"]);
  });

  it("tells the page about an item moved after it opened", async () => {
    const { tab, ids } = await openTab();
    const { useOfflineQueueStore } = await import("../offlineQueueStore");
    const before = tab().items;
    saveLegacy("late");
    await useOfflineQueueStore.persist.rehydrate();
    expect(ids()).toEqual(["late"]);
    expect(tab().items).not.toBe(before);
  });

  it("does not bring back sent items from a tab on the old version", async () => {
    saveLegacy("a");
    const { tab } = await openTab();
    tab().setItems([]);
    // The old tab writes its copy again, with something new in it
    saveLegacy("a", "b");
    expect((await openTab()).ids()).toEqual(["b"]);
  });
});
