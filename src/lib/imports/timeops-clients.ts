import type { ImportClient } from "./client-groups";

/** "omit" leaves out a new client, with its projects and entries. */
export type ClientResolution = "skip" | "create_new" | "merge" | "omit";

interface TimeOpsClient {
  sourceId: string;
  name: string | null;
  conflict: unknown;
}

/** Skip and merge both use the client that is already there. */
export const usesExistingClient = (
  client: Pick<TimeOpsClient, "conflict">,
  resolution: ClientResolution | undefined,
) => !!client.conflict && (resolution === "skip" || resolution === "merge");

/**
 * The clients an import with these choices would create, omitted ones
 * included, with their projects. TimeOps only gives the total number of
 * entries before the import, so entries are not counted here.
 */
export function timeOpsNewClients(
  preview: {
    clients: readonly TimeOpsClient[];
    projects: ReadonlyArray<{ sourceCustomerId: string }>;
  },
  resolutions: Record<string, ClientResolution>,
): ImportClient[] {
  return preview.clients
    .filter((c) => !usesExistingClient(c, resolutions[c.sourceId]))
    .map((c) => ({
      key: c.sourceId,
      name: c.name ?? "Unnamed",
      projects: preview.projects.filter(
        (p) => p.sourceCustomerId === c.sourceId,
      ).length,
    }));
}
