import type { TimeLogProjectPath } from "./import";

type Named = { id: string; name: string };
type Project = Named & { clientId: string | null };
type Task = {
  id: string;
  title: string;
  projectId: string | null;
  clientId: string | null;
};
type Row = {
  clientName?: string | null;
  projectName: string | null;
  taskName?: string | null;
};
const key = (name: string, ...parents: (string | null)[]) =>
  JSON.stringify([...parents, name.trim().toLowerCase()]);

/** Allocate IDs before writing so preview and commit resolve the same hierarchy. */
export function timeLogHierarchy(
  clients: Named[],
  projects: Project[],
  tasks: Task[],
) {
  const clientIds = new Map(clients.map((c) => [key(c.name), c.id]));
  const projectIds = new Map(
    projects.map((p) => [key(p.name, p.clientId), p.id]),
  );
  const taskKey = (
    title: string,
    projectId: string | null,
    clientId: string | null,
  ) => key(title, projectId, projectId ? null : clientId);
  const taskIds = new Map(
    tasks.map((t) => [taskKey(t.title, t.projectId, t.clientId), t.id]),
  );
  const newClients: Named[] = [],
    newProjects: Project[] = [],
    newTasks: Task[] = [];
  const projectPaths: TimeLogProjectPath[] = [];
  function resolve(row: Row) {
    let clientId = null,
      projectId = null,
      taskId = null;
    if (row.clientName) {
      const k = key(row.clientName);
      clientId = clientIds.get(k) ?? crypto.randomUUID();
      if (!clientIds.has(k)) {
        clientIds.set(k, clientId);
        newClients.push({ id: clientId, name: row.clientName });
      }
    }
    if (row.projectName) {
      const k = key(row.projectName, clientId);
      projectId = projectIds.get(k) ?? crypto.randomUUID();
      if (!projectIds.has(k)) {
        projectIds.set(k, projectId);
        projectPaths.push([row.clientName ?? null, row.projectName]);
        newProjects.push({ id: projectId, name: row.projectName, clientId });
      }
    }
    if (row.taskName) {
      const k = taskKey(row.taskName, projectId, clientId);
      taskId = taskIds.get(k) ?? crypto.randomUUID();
      if (!taskIds.has(k)) {
        taskIds.set(k, taskId);
        newTasks.push({ id: taskId, title: row.taskName, projectId, clientId });
      }
    }
    return { clientId, projectId, taskId };
  }
  return { resolve, newClients, newProjects, projectPaths, newTasks };
}

export interface TimeLogClient {
  name: string;
  /** Distinct projects, so portions of a file can be added together. */
  projectNames: string[];
  timeEntries: number;
}

/** Rows and projects per client, in the order they appear in the file. */
export function timeLogClients(rows: readonly Row[]): TimeLogClient[] {
  return mergeTimeLogClients(
    rows.flatMap((r) =>
      r.clientName
        ? [
            {
              name: r.clientName,
              projectNames: r.projectName ? [r.projectName] : [],
              timeEntries: 1,
            },
          ]
        : [],
    ),
  );
}

/** Add up clients that appear more than once, ignoring case. */
export function mergeTimeLogClients(
  list: readonly TimeLogClient[],
): TimeLogClient[] {
  const byName = new Map<
    string,
    { name: string; projects: Map<string, string>; timeEntries: number }
  >();
  for (const c of list) {
    const k = key(c.name);
    const client = byName.get(k) ?? {
      name: c.name,
      projects: new Map(),
      timeEntries: 0,
    };
    byName.set(k, client);
    client.timeEntries += c.timeEntries;
    for (const p of c.projectNames) {
      if (!client.projects.has(key(p))) client.projects.set(key(p), p);
    }
  }
  return [...byName.values()].map((c) => ({
    name: c.name,
    projectNames: [...c.projects.values()],
    timeEntries: c.timeEntries,
  }));
}

type TimeLogEntry = {
  userId: string;
  date: string;
  hours: number | string;
  clientId: string | null;
  projectId: string | null;
  taskId: string | null;
  activity: string;
  description: string | null;
};

export function timeLogKey(entry: TimeLogEntry) {
  return JSON.stringify([
    entry.userId,
    entry.date,
    Number(entry.hours).toFixed(2),
    entry.clientId,
    entry.projectId,
    entry.taskId,
    entry.activity,
    entry.description,
  ]);
}

// Only the old importer substituted this text for a missing description.
// Keep its exact key too, since an old CSV may have supplied the text literally.
export function indexTimeLogEntry(
  keys: Set<string>,
  entry: TimeLogEntry & { source: string | null },
) {
  keys.add(timeLogKey(entry));
  if (
    entry.source === "import" &&
    entry.description === "Importeret fra TimeLog"
  )
    keys.add(timeLogKey({ ...entry, description: null }));
}

export function unseen(
  existing: ReadonlySet<string>,
  batch: Set<string>,
  entry: TimeLogEntry,
) {
  const key = timeLogKey(entry);
  if (existing.has(key) || batch.has(key)) return false;
  batch.add(key);
  return true;
}
