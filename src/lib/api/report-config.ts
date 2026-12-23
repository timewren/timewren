/**
 * The report behind `/reports/time-summary`, `/reports/revenue` and the MCP
 * tools `period_report` and `export_time_report`, so they always cover the
 * same time.
 */
export function periodReportConfig(filter: {
  from: string;
  to: string;
  clientId?: string;
  projectId?: string;
  grouping: "none" | "client" | "project";
}) {
  return {
    audience: "internal" as const,
    filters: {
      dateRange: "custom" as const,
      customStart: filter.from,
      customEnd: filter.to,
      clientIds: filter.clientId ? [filter.clientId] : [],
      projectIds: filter.projectId ? [filter.projectId] : [],
      memberIds: [],
      tagIds: [],
      billable: "all" as const,
      billedStatus: "all" as const,
      includePrepaid: true,
    },
    grouping: filter.grouping,
    sortBy: "date" as const,
    sortDir: "desc" as const,
    columns: [
      "date" as const,
      "client" as const,
      "project" as const,
      "hours" as const,
      "value" as const,
    ],
    branding: {
      showLogo: false,
      primaryColor: "#3b82f6",
      title: "Tidsrapport",
      showSummaryCards: true,
      showClientBreakdown: true,
      showProjectBreakdown: false,
      showEntriesTable: true,
    },
    rounding: "useUserSetting" as const,
  };
}
