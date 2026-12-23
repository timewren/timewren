"use client";

import type { PROJECT_LIST_SUMMARY_COLUMNS } from "@/lib/projects/list-summary";
import type { RouterOutputs } from "@/lib/trpc/routers";
import { trpc } from "@/providers/trpc-provider";

type C = typeof PROJECT_LIST_SUMMARY_COLUMNS;
type FullProject = RouterOutputs["projects"]["list"][number];
type FullClient = NonNullable<FullProject["client"]>;

/** A project in the summary view: only the columns the server sends. */
export type ProjectListSummaryItem = Pick<FullProject, keyof C["project"]> & {
  client: Pick<FullClient, keyof C["client"]> | null;
};

type Options = Parameters<typeof trpc.projects.list.useQuery>[1];

/**
 * `trpc.projects.list.useQuery` with `view: "summary"`
 * (src/lib/projects/list-summary.ts). Same procedure and cache key prefix, so
 * every `utils.projects.list.invalidate()` refreshes it too.
 */
export function useProjectListSummary(options?: Options) {
  const query = trpc.projects.list.useQuery({ view: "summary" }, options);
  return query as Omit<typeof query, "data"> & {
    data: ProjectListSummaryItem[] | undefined;
  };
}
