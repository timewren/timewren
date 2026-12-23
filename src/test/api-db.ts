/**
 * Helpers for database tests of the public API and the MCP endpoint: real route
 * handlers, a real API key. Only for `*.dbtest.ts`.
 */
import { createHash, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { POST as mcpPost } from "@/app/api/v1/mcp/route";
import { db } from "@/lib/db";
import { apiKeys, clients } from "@/lib/db/schema";
import type { Account } from "@/lib/trpc/routers/ext/__tests__/fixture";

export async function createApiKey(
  account: Pick<Account, "userId"> & { orgId: string | null },
  scopes: string[] = ["*"],
): Promise<string> {
  const raw = `tk_live_${randomUUID().replaceAll("-", "")}`;
  await db.insert(apiKeys).values({
    userId: account.userId,
    organizationId: account.orgId,
    name: "Test",
    keyHash: createHash("sha256").update(raw).digest("hex"),
    keyPrefix: raw.slice(0, 16),
    scopes,
  } as never);
  return raw;
}

export async function createClientRow(
  account: Account,
  values: Record<string, unknown> = {},
): Promise<string> {
  const [row] = await db
    .insert(clients)
    .values({
      name: "Acme",
      userId: account.userId,
      organizationId: account.orgId,
      defaultHourlyRate: "100.00",
      ...values,
    } as never)
    .returning({ id: clients.id });
  return row.id;
}

export function apiRequest(
  key: string,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    host?: string;
  } = {},
): NextRequest {
  const host = options.host ?? "localhost";
  return new NextRequest(`http://${host}${path}`, {
    method: options.method ?? (options.body ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${key}`,
      host,
      ...options.headers,
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
}

export async function mcpRpc(
  key: string,
  method: string,
  params: object,
  host = "localhost",
) {
  const res = await mcpPost(
    new Request(`http://${host}/api/v1/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${key}`,
        host,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await res.text();
  const json = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .find((l) => l.startsWith("data:"))
        ?.slice(5);
  return { status: res.status, body: json ? JSON.parse(json) : null };
}

export async function mcpTool(key: string, name: string, args: object = {}) {
  const { status, body } = await mcpRpc(key, "tools/call", {
    name,
    arguments: args,
  });
  const texts: string[] = (body?.result?.content ?? []).map(
    (c: { text: string }) => c.text,
  );
  return {
    status,
    isError: body?.result?.isError === true || !!body?.error,
    text: texts[0] ?? JSON.stringify(body?.error),
    texts,
    structured: body?.result?.structuredContent,
    // Set for successful calls whose first block is JSON
    get data() {
      return JSON.parse(texts[0]);
    },
  };
}
