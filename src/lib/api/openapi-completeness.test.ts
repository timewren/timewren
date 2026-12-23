/**
 * The OpenAPI document covers every REST route and is complete enough for
 * client generators: a new route or operation fails here until it is described.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOpenApiSpec } from "./openapi";

const ROOT = "src/app/api/v1";
// Documents about the API, and the answer for unknown paths
const NOT_OPERATIONS = ["/docs", "/llms.txt", "/openapi.json", "/{...path}"];

type Operation = {
  operationId?: string;
  description?: string;
  responses: Record<
    string,
    { $ref?: string; content?: Record<string, { schema?: unknown }> }
  >;
};

const spec = buildOpenApiSpec();
const operations = Object.entries(
  spec.paths as unknown as Record<string, Record<string, Operation>>,
).flatMap(([path, item]) =>
  Object.entries(item).map(([method, op]) => ({
    name: `${method.toUpperCase()} ${path}`,
    op,
  })),
);

function routeOperations(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return routeOperations(file);
    if (entry.name !== "route.ts") return [];
    const path = dir.slice(ROOT.length).replace(/\[([^\]]+)\]/g, "{$1}");
    if (NOT_OPERATIONS.includes(path)) return [];
    const exported = readFileSync(file, "utf8").matchAll(
      /export (?:async function|const|function) (GET|POST|PUT|PATCH|DELETE)\b/g,
    );
    return [...exported].map(([, method]) => `${method} /api/v1${path}`);
  });
}

describe("OpenAPI completeness", () => {
  it("documents every route", () => {
    const documented = new Set(operations.map((o) => o.name));
    const missing = routeOperations(ROOT).filter((r) => !documented.has(r));
    expect(missing).toEqual([]);
  });

  it("gives every operation a unique operationId and a description", () => {
    expect(
      operations.filter((o) => !o.op.operationId).map((o) => o.name),
    ).toEqual([]);
    expect(
      operations.filter((o) => !o.op.description).map((o) => o.name),
    ).toEqual([]);
    const ids = operations.map((o) => o.op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("documents 429 and 500 on every operation", () => {
    const missing = operations.filter(
      (o) => !(o.op.responses["429"] && o.op.responses["500"]),
    );
    expect(missing.map((o) => o.name)).toEqual([]);
  });

  it("types every success body", () => {
    const untyped = operations.filter(({ op }) => {
      const [status, response] =
        Object.entries(op.responses).find(([s]) => s.startsWith("2")) ?? [];
      if (status === "204") return false;
      return !Object.values(response?.content ?? {}).some((c) => c.schema);
    });
    expect(untyped.map((o) => o.name)).toEqual([]);
  });
});
