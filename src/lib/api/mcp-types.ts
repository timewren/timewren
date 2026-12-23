/** Types shared by the MCP route and the modules that register tools on it */
import type { createMcpHandler } from "mcp-handler";
import type { appRouter } from "@/lib/trpc/routers/index";

export type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

export type ToolContext = {
  http?: {
    authInfo?: {
      clientId?: string;
      scopes?: string[];
      extra?: {
        userId?: unknown;
        organizationId?: unknown;
        locale?: unknown;
        /** The API key's or AI app's name */
        appName?: unknown;
        authType?: unknown;
      };
    };
  };
};

export type CallerFrom = (
  ctx: ToolContext,
) => ReturnType<typeof appRouter.createCaller>;
