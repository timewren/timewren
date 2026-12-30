/** Several clients can each have a project with the same name. */
export function byName<T extends { name: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.name.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return (name: string) => groups.get(name.toLowerCase()) ?? [];
}

/** What to tell the user about a row without a project, in "serverErrors". */
export const PROJECT_PROBLEMS = {
  several: "dataExport.importProjectSeveral",
  otherClient: "dataExport.importProjectOtherClient",
} as const;

/**
 * The one project a row can mean, among those with the name in the file. `clientIds` are
 * the clients with the name in the file, or null when the row has no client. A project
 * without a client can be used by any.
 */
export function projectOfRow<T extends { clientId: string | null }>(
  named: T[],
  clientIds: string[] | null,
): { project?: T; problem?: keyof typeof PROJECT_PROBLEMS } {
  if (named.length === 0) return {};
  const own =
    clientIds === null
      ? named
      : named.filter((p) => p.clientId && clientIds.includes(p.clientId));
  const fitting = own.length > 0 ? own : named.filter((p) => !p.clientId);
  if (fitting.length === 1) return { project: fitting[0] };
  return { problem: fitting.length > 1 ? "several" : "otherClient" };
}
