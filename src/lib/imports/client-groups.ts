/** A client in the file, and how much of the file belongs to it. */
export interface ImportClient {
  /** Identifies the client in `newClients`, the user's choice. */
  key: string;
  name: string;
  projects?: number;
  timeEntries?: number;
  tasks?: number;
  prepaidPackages?: number;
}

/** Count rows per client name, in the order the names appear in the file. */
export function groupByClient<T>(
  rows: readonly T[],
  nameOf: (row: T) => string,
  countOf: (rows: T[]) => Omit<ImportClient, "key" | "name">,
): ImportClient[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const name = nameOf(row);
    const group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  return [...groups].map(([name, group]) => ({
    key: name,
    name,
    ...countOf(group),
  }));
}
