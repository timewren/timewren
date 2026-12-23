import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import da from "@/i18n/messages/da/settingsAiApps.json";
import { MCP_TOOL_SCOPES } from "./mcp-scopes";
import { DANISH_TOOL_TEXTS } from "./mcp-tool-texts";

const tools = Object.entries(MCP_TOOL_SCOPES);
const scopesOf = (scope: (typeof tools)[number][1]) =>
  scope === null ? [] : Array.isArray(scope) ? scope : [scope];

describe("every MCP tool is described everywhere", () => {
  it("has a Danish title and description", () => {
    expect(Object.keys(DANISH_TOOL_TEXTS).sort()).toEqual(
      tools.map(([name]) => name).sort(),
    );
  });

  it("has a text in the list of AI changes when it writes", () => {
    const logged = tools
      .filter(([, scope]) =>
        scopesOf(scope).some((s) => s.permission === "write"),
      )
      // A batch is logged as that many single entries
      .map(([name]) => name)
      .filter((name) => name !== "create_time_entries");
    expect(Object.keys(da.activity).sort()).toEqual(
      [...logged, "other"].sort(),
    );
  });

  it.each(["en", "da", "de", "es"])(
    "is in the %s documentation with its scopes",
    (locale) => {
      const page = readFileSync(`content/docs/${locale}/api/mcp.mdx`, "utf8");
      const rows = new Map(
        [...page.matchAll(/^\| `(\w+)` \| (.*?) \|/gm)].map((m) => [
          m[1],
          m[2],
        ]),
      );
      expect([...rows.keys()].sort()).toEqual(tools.map(([n]) => n).sort());
      for (const [name, scope] of tools) {
        for (const s of scopesOf(scope)) {
          expect(rows.get(name), name).toContain(
            `${s.resource}:${s.permission}`,
          );
        }
      }
    },
  );
});
