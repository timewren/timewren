/**
 * `projects.list({ view: "summary" })`: the columns the web UI's pickers and
 * lists read, instead of every column of the project and its client. Most
 * pages load the list, and it is fetched again after a save.
 *
 * The default view is unchanged: REST v1, MCP, the browser extension and the
 * apps get the full rows. Web callers use `useProjectListSummary`
 * (src/hooks/useProjectListSummary.ts), whose type only has these columns, so
 * reading anything else fails in tsc instead of being silently undefined.
 */
export const PROJECT_LIST_SUMMARY_COLUMNS = {
  project: {
    id: true,
    name: true,
    clientId: true,
    status: true,
    hourlyRate: true,
    // Timer picker (description) and same-name projects on Home (createdAt)
    description: true,
    createdAt: true,
  },
  client: {
    id: true,
    name: true,
    company: true,
  },
} as const;
