import { hasScope, type Resource } from "./scopes";

interface Scope {
  resource: Resource;
  permission: "read" | "write";
}
/** A list means every scope in it is needed */
type ToolScope = Scope | Scope[] | null;

/**
 * Scope-krav pr. MCP-værktøj — samme ressource og handling som den tilsvarende
 * REST-rute. `null` = intet scope-krav (som GET /api/v1/me).
 */
export const MCP_TOOL_SCOPES: Record<string, ToolScope> = {
  whoami: null,
  list_clients: { resource: "clients", permission: "read" },
  get_client: { resource: "clients", permission: "read" },
  create_client: { resource: "clients", permission: "write" },
  list_time_entries: { resource: "time", permission: "read" },
  create_time_entry: { resource: "time", permission: "write" },
  create_time_entries: { resource: "time", permission: "write" },
  update_time_entry: { resource: "time", permission: "write" },
  list_activity_types: { resource: "time", permission: "read" },
  list_prepaid_packages: { resource: "prepaid", permission: "read" },
  unbilled_summary: { resource: "reports", permission: "read" },
  list_invoices: { resource: "invoices", permission: "read" },
  // REST kræver invoices:write, også ved dryRun
  invoice_from_time_entries: { resource: "invoices", permission: "write" },
  send_invoice: { resource: "invoices", permission: "write" },
  preview_invoice: { resource: "invoices", permission: "read" },
  list_projects: { resource: "projects", permission: "read" },
  find: [
    { resource: "projects", permission: "read" },
    { resource: "clients", permission: "read" },
  ],
  // MCP Apps (#1357): samme læsescope som list_time_entries/list_prepaid_packages.
  // Visningernes skrivninger kalder update_time_entry og rammer dens time:write.
  week_timesheet: { resource: "time", permission: "read" },
  klippekort_status: { resource: "prepaid", permission: "read" },
  timer_status: { resource: "time", permission: "read" },
  start_timer: { resource: "time", permission: "write" },
  stop_timer: { resource: "time", permission: "write" },
  pause_timer: { resource: "time", permission: "write" },
  resume_timer: { resource: "time", permission: "write" },
  switch_timer: { resource: "time", permission: "write" },
  delete_time_entry: { resource: "time", permission: "write" },
  list_tasks: { resource: "tasks", permission: "read" },
  create_task: { resource: "tasks", permission: "write" },
  update_task: { resource: "tasks", permission: "write" },
  complete_task: { resource: "tasks", permission: "write" },
  delete_task: { resource: "tasks", permission: "write" },
  create_project: { resource: "projects", permission: "write" },
  update_project: { resource: "projects", permission: "write" },
  klippekort_usage: { resource: "prepaid", permission: "read" },
  create_prepaid_package: { resource: "prepaid", permission: "write" },
  top_up_prepaid_package: { resource: "prepaid", permission: "write" },
  get_invoice: { resource: "invoices", permission: "read" },
  create_invoice: { resource: "invoices", permission: "write" },
  add_invoice_line: { resource: "invoices", permission: "write" },
  remove_invoice_line: { resource: "invoices", permission: "write" },
  set_missing_prices: { resource: "invoices", permission: "write" },
  mark_invoice_paid: { resource: "invoices", permission: "write" },
  period_report: { resource: "reports", permission: "read" },
  export_time_report: { resource: "reports", permission: "read" },
};

type ToolCallback = (...args: unknown[]) => unknown;

/**
 * Pakker `server.registerTool` ind, så hvert værktøjs callback først tjekker
 * API-nøglens scopes (fra AuthInfo) med samme `hasScope` som REST. Et værktøj
 * uden mapping kan ikke registreres (fail closed).
 */
export function guardToolScopes(server: {
  // biome-ignore lint/suspicious/noExplicitAny: McpServer.registerTool er stærkt generisk
  registerTool: (...args: any[]) => unknown;
}): void {
  const register = server.registerTool.bind(server);
  server.registerTool = (name: string, config: unknown, cb: ToolCallback) => {
    if (!Object.hasOwn(MCP_TOOL_SCOPES, name)) {
      throw new Error(`MCP tool "${name}" has no scope mapping`);
    }
    const required = MCP_TOOL_SCOPES[name];
    const guarded: ToolCallback = (...args) => {
      if (required) {
        const needed = Array.isArray(required) ? required : [required];
        // extra er altid sidste argument (args, extra) eller (extra)
        const extra = args[args.length - 1] as
          | {
              http?: {
                authInfo?: {
                  scopes?: string[];
                  extra?: { writeDenied?: unknown };
                };
              };
            }
          | undefined;
        // Skrive-værktøjer kræver aktivt abonnement (account-gate.ts, sat af
        // verifyMcpToken); læse-værktøjer virker også for udløbne konti.
        const writeDenied = extra?.http?.authInfo?.extra?.writeDenied;
        if (
          needed.some((s) => s.permission === "write") &&
          typeof writeDenied === "string"
        ) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: `Subscription required: ${writeDenied} Reading data still works.`,
              },
            ],
          };
        }
        const scopes = extra?.http?.authInfo?.scopes ?? [];
        const missing = needed.find(
          (s) => !hasScope(scopes, s.resource, s.permission),
        );
        if (missing) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: `Forbidden: missing required scope ${missing.resource}:${missing.permission}. This API key does not grant that access.`,
              },
            ],
          };
        }
      }
      return cb(...args);
    };
    return register(name, config, guarded);
  };
}
