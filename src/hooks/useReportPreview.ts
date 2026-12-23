"use client";

import { skipToken } from "@tanstack/react-query";
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter, RouterOutputs } from "@/lib/trpc/routers";
import { trpc } from "@/providers/trpc-provider";

type Full = RouterOutputs["reports"]["getReportData"];
type FullGroup = Full["aggregates"]["groups"][number];

/** Som `getReportData`, men `entries` er kun de viste, og grupper har ingen. */
export type ReportPreviewData = Omit<Full, "aggregates" | "activeDays"> & {
  aggregates: Omit<Full["aggregates"], "groups"> & {
    groups: Omit<FullGroup, "entries">[];
  };
  /** Dage (dansk tid) med mindst én post i hele rapporten. */
  activeDays: number;
};

type Input = Omit<
  inferRouterInputs<AppRouter>["reports"]["getReportData"],
  "view"
>;

/**
 * `trpc.reports.getReportData.useQuery` med `view: "preview"`: svaret følger
 * ikke antallet af poster, og typen har kun det, visningen indeholder. Samme
 * procedure og cachenøgle-præfiks, så invalidering rammer den også.
 */
export function useReportPreview(
  input: Input | null,
  options?: { staleTime?: number },
) {
  const query = trpc.reports.getReportData.useQuery(
    input ? { ...input, view: "preview" } : skipToken,
    options,
  );
  return query as Omit<typeof query, "data"> & {
    data: ReportPreviewData | undefined;
  };
}
