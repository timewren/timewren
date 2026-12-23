import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_ROUTES,
  CATALOG_MODULES,
  clientGraph,
  findViolations,
  isClientBoundary,
  MARKETING_ROUTES,
  staticImports,
} from "./client-graph.mjs";

const root = process.cwd();
const rel = (f: string) => f.slice(root.length + 1);

describe("staticImports", () => {
  it("follows value and side-effect imports and re-exports", () => {
    const code = [
      'import a from "./a";',
      'import { b, type B } from "@/b";',
      'import * as c from "./c";',
      'import "./d";',
      'export { e } from "./e";',
      'export * from "./f";',
    ].join("\n");
    expect(staticImports(code)).toEqual([
      "./a",
      "@/b",
      "./c",
      "./d",
      "./e",
      "./f",
    ]);
  });

  it("skips type-only imports, comments and dynamic imports", () => {
    const code = [
      'import type { A } from "./a";',
      'import { type B, type C } from "./b";',
      'export type { D } from "./d";',
      '// import x from "./commented";',
      '/* import y from "./block"; */',
      'const z = await import("./lazy");',
    ].join("\n");
    expect(staticImports(code)).toEqual([]);
  });
});

describe("isClientBoundary", () => {
  it("sees the directive after comments, not later in the file", () => {
    expect(isClientBoundary('// x\n/* y */\n"use client";\n')).toBe(true);
    expect(isClientBoundary('import a from "a";\n"use client";\n')).toBe(false);
  });
});

describe("marketing client graph (#1293)", () => {
  it("walks into the front page's client components", () => {
    const files = [...clientGraph(MARKETING_ROUTES["timetrack /"]).keys()].map(
      rel,
    );
    expect(files).toContain("src/components/NavigationClient.tsx");
    expect(files).toContain("src/lib/config.ts");
    // A server-only file of the route is not client JS.
    expect(files).not.toContain("src/app/(marketing)/page.tsx");
  });

  it("flags a client component that imports plan-gate (the old config.ts chain)", () => {
    const probe = join(root, "src/__probe__.tsx");
    const readFile = (f: string) =>
      f === probe
        ? '"use client";\nimport { FREE_MAX_SEATS } from "@/lib/billing/plan-gate";\n'
        : readFileSync(f, "utf8");
    const violations = findViolations({ probe: [probe] }, { readFile });
    const files = violations.map((v) => v.file);
    expect(files).toContain("src/i18n/shared-text.ts");
    expect(files).toContain("src/i18n/sync-text.ts");
  });

  it("keeps every catalog out of the marketing pages and the global client code", () => {
    expect(findViolations()).toEqual([]);
  });

  it("plan-caps.ts stays import-free, so config.ts can read it on the client", () => {
    const code = readFileSync(
      join(root, "src/lib/billing/plan-caps.ts"),
      "utf8",
    );
    expect(staticImports(code)).toEqual([]);
  });
});

describe("app, portal and form pages", () => {
  const options = { forbidden: CATALOG_MODULES };

  it("get the text helpers, but none of their catalogs", () => {
    const files = [...clientGraph(APP_ROUTES["app /dashboard"]).keys()].map(
      rel,
    );
    expect(files).toContain("src/i18n/text-catalogs/browser.ts");
    expect(files).not.toContain("src/i18n/text-catalogs/server.ts");
    expect(findViolations(APP_ROUTES, options)).toEqual([]);
  });

  it("fail when plan-gate imports a full catalog again", () => {
    const planGate = join(root, "src/lib/billing/plan-gate.ts");
    const readFile = (f: string) =>
      f === planGate
        ? `import labels from "@/i18n/catalogs/sharedLabels";\n${readFileSync(f, "utf8")}`
        : readFileSync(f, "utf8");
    const violations = findViolations(
      { dashboard: APP_ROUTES["app /dashboard"] },
      { ...options, readFile },
    );
    expect(violations.map((v) => v.file)).toEqual(
      expect.arrayContaining([
        "src/i18n/catalogs/sharedLabels.ts",
        "src/i18n/messages/tr/sharedLabels.json",
      ]),
    );
  });

  it("use the server's catalogs outside the browser", () => {
    const seen: string[] = [];
    clientGraph(["src/i18n/shared-text.ts"], {
      readFile: (f) => {
        seen.push(rel(f));
        return readFileSync(f, "utf8");
      },
    });
    expect(seen).toContain("src/i18n/text-catalogs/server.ts");
  });
});
