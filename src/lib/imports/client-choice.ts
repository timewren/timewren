import type { ImportClientPreview } from "./client-capacity";

/** What the user must decide before the import, from the preview. */
export interface ImportChoice {
  /** More new clients than the plan has room for: the user chooses. */
  mustChoose: boolean;
  /** Chosen keys that are still new in the file. */
  selected: string[];
  /** No more clients can be ticked. */
  full: boolean;
  /** Nothing in the file could be imported with this choice. */
  empty: boolean;
  canImport: boolean;
  /** For the server: undefined means every new client. */
  newClients: string[] | undefined;
}

export function importChoice(
  preview: Pick<ImportClientPreview, "newClients"> & {
    capacity: Pick<ImportClientPreview["capacity"], "remaining">;
  },
  ticked: ReadonlySet<string>,
  /** The file also has something for existing clients, or without a client. */
  hasOther: boolean,
): ImportChoice {
  const { newClients } = preview;
  const { remaining } = preview.capacity;
  const mustChoose = remaining !== null && newClients.length > remaining;
  const selected = newClients.map((c) => c.key).filter((k) => ticked.has(k));
  const empty = mustChoose && selected.length === 0 && !hasOther;
  return {
    mustChoose,
    selected,
    full: remaining !== null && selected.length >= remaining,
    empty,
    canImport: !mustChoose || (selected.length <= remaining && !empty),
    newClients: mustChoose ? selected : undefined,
  };
}
