/**
 * What AI apps and API keys changed through MCP, one row in the organization's
 * event log per successful call: which app, which tool, how many rows. Never
 * arguments, names or text, because the log is kept for years.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import { MCP_ACTION } from "@/lib/api/mcp-action-name";
import { MCP_TOOL_SCOPES } from "@/lib/api/mcp-scopes";
import { identityFrom } from "@/lib/api/mcp-tool-helpers";
import type { ToolContext } from "@/lib/api/mcp-types";
import { resolvePrimaryOrgId } from "@/lib/auth/active-org";
import { db } from "@/lib/db";
import { orgAuditLogs } from "@/lib/db/schema";
import { logOrgAudit } from "@/lib/org-audit";

type ToolResult = {
  isError?: boolean;
  content?: { type: string; text?: string }[];
};
type ToolCallback = (...args: unknown[]) => unknown;

function isWriteTool(name: string): boolean {
  const scope = MCP_TOOL_SCOPES[name];
  const scopes = Array.isArray(scope) ? scope : scope ? [scope] : [];
  return scopes.some((s) => s.permission === "write");
}

function resultData(result: ToolResult): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(result.content?.[0]?.text ?? "");
    return data && typeof data === "object"
      ? (data as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Has a call with this idempotency key been logged? Then nothing new happened. */
async function alreadyLogged(orgId: string, tool: string, requestKey: string) {
  const [row] = await db
    .select({ id: orgAuditLogs.id })
    .from(orgAuditLogs)
    .where(
      and(
        eq(orgAuditLogs.organizationId, orgId),
        eq(orgAuditLogs.action, MCP_ACTION),
        gt(orgAuditLogs.createdAt, new Date(Date.now() - 24 * 3_600_000)),
        sql`${orgAuditLogs.metadata}->>'tool' = ${tool}`,
        sql`${orgAuditLogs.metadata}->>'requestKey' = ${requestKey}`,
      ),
    )
    .limit(1);
  return !!row;
}

export async function recordMcpAction(
  name: string,
  args: Record<string, unknown>,
  result: ToolResult,
  ctx: ToolContext,
): Promise<void> {
  const info = ctx.http?.authInfo;
  const { userId, organizationId } = identityFrom(ctx);
  const orgId = organizationId ?? (await resolvePrimaryOrgId({ db, userId }));
  if (!orgId) return;

  const data = resultData(result);
  const batch = name === "create_time_entries";
  const count = batch ? Number(data.created ?? 0) : 1;
  if (count < 1) return;
  // A batch counts as that many single entries
  const tool = batch ? "create_time_entry" : name;
  // The batch result already tells new rows from repeated ones
  const requestKey =
    !batch && typeof args.idempotencyKey === "string"
      ? args.idempotencyKey
      : undefined;
  if (requestKey && (await alreadyLogged(orgId, tool, requestKey))) return;

  const targetId = args.id ?? data.id;
  await logOrgAudit(db, orgId, userId, MCP_ACTION, {
    metadata: {
      tool,
      count,
      appId: info?.clientId ?? null,
      appName: info?.extra?.appName ?? null,
      viaApiKey: info?.extra?.authType !== "oauth",
      ...(typeof targetId === "string" ? { targetId } : {}),
      ...(requestKey ? { requestKey } : {}),
    },
  });
}

/** Log every successful call of a tool that writes. A preview is not a write. */
export function logToolActions(server: {
  // biome-ignore lint/suspicious/noExplicitAny: McpServer.registerTool is heavily generic
  registerTool: (...args: any[]) => unknown;
}): void {
  const register = server.registerTool.bind(server);
  server.registerTool = (name: string, config: unknown, cb: ToolCallback) => {
    if (!isWriteTool(name)) return register(name, config, cb);
    return register(name, config, async (...callArgs: unknown[]) => {
      const result = (await cb(...callArgs)) as ToolResult;
      const args = (callArgs[0] ?? {}) as Record<string, unknown>;
      if (!result.isError && args.dryRun !== true) {
        await recordMcpAction(
          name,
          args,
          result,
          callArgs[callArgs.length - 1] as ToolContext,
        ).catch((error) => {
          // The change is made; a missing log row must not look like a failure
          console.error("[mcp-actions] Failed to log:", error);
        });
      }
      return result;
    });
  };
}
