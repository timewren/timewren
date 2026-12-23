/** Agents and users read the tool tables, so they must list every tool. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MCP_TOOL_SCOPES } from "./mcp-scopes";

vi.mock("@/lib/db", () => ({ db: {} }));

describe("MCP documentation", () => {
  it.each(["da", "de", "en", "es"])("lists every tool (%s)", (language) => {
    const page = readFileSync(`content/docs/${language}/api/mcp.mdx`, "utf8");
    const listed = [...page.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
    expect(listed.sort()).toEqual(Object.keys(MCP_TOOL_SCOPES).sort());
  });
});
