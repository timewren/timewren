import { TRPCError } from "@trpc/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appCodeError } from "@/lib/trpc/app-code";

// tRPC-calleren er en stub: testen ser kun på, hvordan værktøjet
// viderebringer en fejl fra planens kundeloft (#1307).
const caller = vi.hoisted(() => ({
  clients: { create: vi.fn(), getById: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/api/mcp-auth", () => ({ verifyMcpToken: vi.fn() }));
vi.mock("@/lib/trpc/routers/index", () => ({
  appRouter: { createCaller: () => caller },
}));

type ToolCb = (args: unknown, extra: unknown) => Promise<unknown>;
const captured = vi.hoisted(() => ({
  init: null as null | ((server: unknown) => void),
}));
vi.mock("mcp-handler", () => ({
  createMcpHandler: (init: (server: unknown) => void) => {
    captured.init = init;
    return () => new Response();
  },
  withMcpAuth: (handler: unknown) => handler,
}));

import "./route";

const tools = new Map<string, ToolCb>();
const extra = {
  http: { authInfo: { scopes: ["*"], extra: { userId: "user-1" } } },
};
const createClient = () => tools.get("create_client")?.({ name: "A" }, extra);

beforeAll(() => {
  captured.init?.({
    registerTool: (name: string, _config: unknown, cb: ToolCb) => {
      tools.set(name, cb);
    },
    registerResource: () => {},
    registerPrompt: () => {},
  });
});

beforeEach(() => vi.clearAllMocks());

describe("MCP create_client at the plan's client limit (#1307)", () => {
  it("returns the message with a link to the plans", async () => {
    const url = "https://example.com/dashboard/settings/subscription";
    caller.clients.create.mockRejectedValue(
      appCodeError("FORBIDDEN", "PLAN_LIMIT_REACHED", "Limit reached.", url),
    );
    await expect(createClient()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: `Limit reached. ${url}`,
    });
  });

  it("passes other errors on unchanged", async () => {
    const error = new TRPCError({ code: "FORBIDDEN", message: "No access" });
    caller.clients.create.mockRejectedValue(error);
    await expect(createClient()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No access",
    });
  });
});
