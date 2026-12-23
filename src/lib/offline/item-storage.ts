import type { QueueItem } from "./queue";

/**
 * Where the offline queue lives: one localStorage key per item, so tabs never
 * write each other's items. A tab only touches the keys of items it added,
 * changed or removed since it last read, however old its copy is. That holds
 * without a lock, so an item is stored before the enqueue call returns.
 */
const SEPARATOR = ":item:";
const MOVED = ":moved";
const MOVED_LIMIT = 500;

interface Stored {
  /** Queue position. Two tabs may pick the same one; then time decides. */
  seq: number;
  item: QueueItem;
}

interface Known extends Stored {
  json: string;
}

export class ItemStorage {
  private known = new Map<string, Known>();
  /** Items the browser refused to store (full). They live in this tab. */
  private unsaved = new Set<string>();
  private readonly prefix: string;

  constructor(
    private readonly baseKey: string,
    private readonly storage: () => Storage | null,
  ) {
    this.prefix = baseKey + SEPARATOR;
  }

  ownsKey(key: string | null): boolean {
    return key === null || key.startsWith(this.prefix);
  }

  /** The stored queue. Returns `current` itself when nothing has changed. */
  read(current: QueueItem[]): QueueItem[] {
    const storage = this.storage();
    if (!storage) return current;
    const found = new Map<string, Known>();
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(this.prefix)) continue;
      const opId = key.slice(this.prefix.length);
      const json = storage.getItem(key);
      if (json === null) continue;
      const before = this.known.get(opId);
      if (before?.json === json) {
        found.set(opId, before);
        continue;
      }
      try {
        found.set(opId, { ...(JSON.parse(json) as Stored), json });
      } catch {
        // Unreadable: left alone rather than deleted
      }
    }
    this.known = found;
    const items = [...found.values()]
      .sort(
        (a, b) =>
          a.seq - b.seq ||
          a.item.createdAt - b.item.createdAt ||
          (a.item.opId < b.item.opId ? -1 : 1),
      )
      .map((s) => s.item);
    items.push(
      ...current.filter((i) => this.unsaved.has(i.opId) && !found.has(i.opId)),
    );
    const same =
      items.length === current.length &&
      items.every((i, n) => i === current[n]);
    return same ? current : items;
  }

  /** Store what this tab changed since it last read. */
  write(items: readonly QueueItem[]): void {
    const storage = this.storage();
    if (!storage) return;
    const kept = new Set(items.map((i) => i.opId));
    for (const opId of [...this.known.keys(), ...this.unsaved]) {
      if (kept.has(opId)) continue;
      storage.removeItem(this.prefix + opId);
      this.known.delete(opId);
      this.unsaved.delete(opId);
    }
    let last = Math.max(0, ...[...this.known.values()].map((k) => k.seq));
    for (const item of items) {
      const before = this.known.get(item.opId);
      if (before?.item === item) continue;
      const seq = before?.seq ?? ++last;
      const json = JSON.stringify({ seq, item } satisfies Stored);
      if (before?.json === json) continue;
      try {
        storage.setItem(this.prefix + item.opId, json);
        this.known.set(item.opId, { seq, item, json });
        this.unsaved.delete(item.opId);
      } catch (error) {
        this.unsaved.add(item.opId);
        console.error("[Offline queue] Could not store an item:", error);
      }
    }
  }

  /**
   * Items saved by a version that kept the whole queue in one key. A tab still
   * running that version can write its copy again, so each is moved only once.
   */
  takeLegacy(items: readonly QueueItem[]): QueueItem[] {
    const storage = this.storage();
    if (!storage || items.length === 0) return [];
    let moved: string[] = [];
    try {
      moved = JSON.parse(storage.getItem(this.baseKey + MOVED) ?? "[]");
    } catch {
      // Treated as nothing moved: the items carry keys the server recognises
    }
    return items.filter((i) => !moved.includes(i.opId));
  }

  /** Call when the items are stored under their own keys. */
  markMoved(items: readonly QueueItem[]): void {
    const stored = items.map((i) => i.opId).filter((id) => this.known.has(id));
    const storage = this.storage();
    if (!storage || stored.length === 0) return;
    try {
      const key = this.baseKey + MOVED;
      const moved = JSON.parse(storage.getItem(key) ?? "[]") as string[];
      storage.setItem(
        key,
        JSON.stringify([...moved, ...stored].slice(-MOVED_LIMIT)),
      );
    } catch {
      // Moved again next time, with the same keys
    }
  }
}
