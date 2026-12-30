import { globSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clientGraph } from "../../scripts/perf/client-graph.mjs";
import {
  ADMIN_SECTION_NAMESPACES,
  APP_SYNC_SECTIONS,
  dashboardMessages,
  ENTERPRISE_SECTION_NAMESPACES,
  PORTAL_TEXT_NAMESPACES,
  PUBLIC_SYNC_SECTIONS,
  PUBLIC_TEXT_NAMESPACES,
  SERVER_ONLY_NAMESPACES,
  withoutServerNamespaces,
} from "./client-messages";
import { TEXT_NAMESPACES } from "./text-catalogs/types";

describe("withoutServerNamespaces", () => {
  it("fjerner serverens navneområder og beholder resten", () => {
    const out = withoutServerNamespaces({
      time: { a: "1" },
      serverErrors: { b: "2" },
      emailsAuth: { c: "3" },
    });
    expect(Object.keys(out)).toEqual(["time"]);
  });

  describe("demo-teksterne", () => {
    afterEach(() => vi.unstubAllEnvs());
    const messages = { time: { a: "1" }, demo: { b: "2" } };

    it("sendes kun med i demo-tilstand (DEMO_MODE=1)", () => {
      vi.stubEnv("DEMO_MODE", "");
      expect(Object.keys(withoutServerNamespaces(messages))).toEqual(["time"]);
      vi.stubEnv("DEMO_MODE", "1");
      expect(Object.keys(withoutServerNamespaces(messages))).toEqual([
        "time",
        "demo",
      ]);
    });
  });
});

describe("SERVER_ONLY_NAMESPACES", () => {
  it("bruges ikke af nogen klientkomponent", () => {
    const root = join(__dirname, "..");
    const offenders: string[] = [];
    for (const rel of globSync("**/*.{ts,tsx}", { cwd: root })) {
      if (/\.test\.|__tests__/.test(rel)) continue;
      const src = readFileSync(join(root, rel), "utf8");
      if (!/^\s*["']use client["']/m.test(src.slice(0, 400))) continue;
      for (const ns of SERVER_ONLY_NAMESPACES) {
        const re = new RegExp(
          `use(Safe)?Translations(<[^>]*>)?\\(\\s*["'\`]${ns}["'\`.]`,
        );
        if (re.test(src)) offenders.push(`${rel}: ${ns}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/** Navneområder og dele af serverSync, som browserkoden på ruterne læser. */
function clientTexts(pattern: string) {
  const root = join(__dirname, "../..");
  const shared = new Map<string, string>();
  const sections = new Map<string, string>();
  const entries = globSync(pattern, { cwd: root })
    .filter(
      (file) => !/\.test\.|__tests__|^src\/components\/email\//.test(file),
    )
    // Komponenter kan også hentes dynamisk, og det følger grafen ikke.
    .map((file) =>
      file.startsWith("src/components/") ? { file, client: true } : file,
    );
  for (const file of clientGraph(entries).keys()) {
    const rel = relative(root, file);
    if (!/\.tsx?$/.test(rel) || rel.startsWith("src/i18n/")) continue;
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\bsharedT\(\s*["'`](\w+)["'`]/g))
      shared.set(m[1], rel);
    for (const m of src.matchAll(/\b(?:st|syncT)\(\s*["'`](\w+)\./g))
      sections.set(m[1], rel);
  }
  return { shared, sections };
}

describe("tekster til syncT og sharedT", () => {
  it.each([
    [
      "offentlige sider",
      "src/app/{(marketing),(instance)}/**/{layout,page}.tsx",
      PUBLIC_TEXT_NAMESPACES,
      PUBLIC_SYNC_SECTIONS,
    ],
    [
      "portalen",
      "src/app/(app)/portal/**/{layout,page}.tsx",
      PORTAL_TEXT_NAMESPACES,
      PUBLIC_SYNC_SECTIONS,
    ],
    [
      "invitation, enhed og adgangskode",
      "src/app/(app)/auth/**/{layout,page}.tsx",
      PUBLIC_TEXT_NAMESPACES,
      PUBLIC_SYNC_SECTIONS,
    ],
    [
      "appen",
      "{src/app/(app)/{dashboard,admin}/**/{layout,page,error},src/components/**/*}.tsx",
      TEXT_NAMESPACES,
      APP_SYNC_SECTIONS,
    ],
  ])("%s får alt, browserkoden bruger", (_name, pattern, namespaces, sent) => {
    const { shared, sections } = clientTexts(pattern);
    expect(shared.size).toBeGreaterThan(0);
    expect(sections.size).toBeGreaterThan(0);
    const missing = [
      ...[...shared].filter(([ns]) => !namespaces.includes(ns as never)),
      ...[...sections].filter(([key]) => !sent.includes(key as never)),
    ];
    expect(missing).toEqual([]);
  });
});

describe("dashboardets beskeder", () => {
  it("udelader sektionernes tekster, men ikke ImpersonationBanners", () => {
    const out = dashboardMessages({
      common: {},
      adminShell: {},
      adminUsers: {},
      enterpriseAudit: {},
      enterpriseSettings: {},
      serverErrors: {},
    });
    expect(Object.keys(out)).toEqual([
      "common",
      "adminShell",
      "enterpriseAudit",
    ]);
  });

  // Komponenter under components/admin og components/enterprise er kun med,
  // når noget uden for sektionen importerer dem.
  it("ingen komponent uden for sektionerne bruger en udeladt tekst", () => {
    const root = join(__dirname, "../..");
    const entries = globSync(
      [
        "src/app/(app)/dashboard/**/*.tsx",
        "src/components/**/*.tsx",
        "src/{hooks,lib,providers}/**/*.{ts,tsx}",
      ],
      { cwd: root },
    )
      .filter(
        (file) =>
          !/\.test\.|__tests__|^src\/components\/(admin|enterprise|email)\/|\/dashboard\/(admin|enterprise)\//.test(
            file,
          ),
      )
      .filter(
        (file) =>
          file.startsWith("src/components/") ||
          /^\s*["']use client["']/m.test(
            readFileSync(join(root, file), "utf8").slice(0, 400),
          ),
      )
      .map((file) => ({ file, client: true }));
    const removed: readonly string[] = [
      ...ADMIN_SECTION_NAMESPACES,
      ...ENTERPRISE_SECTION_NAMESPACES,
    ];
    const files = [...clientGraph(entries).keys()].map((f) =>
      relative(root, f),
    );
    // Vagten ser de to komponenter, der deles på tværs af sektionerne.
    expect(files).toContain("src/components/admin/ImpersonationBanner.tsx");
    expect(files).toContain("src/components/enterprise/AuditEntryList.tsx");

    const offenders: string[] = [];
    for (const file of files) {
      if (!/\.tsx?$/.test(file) || file.startsWith("src/i18n/")) continue;
      const src = readFileSync(join(root, file), "utf8");
      for (const m of src.matchAll(
        /(?:use(?:Safe)?Translations(?:<[^>]*>)?|\bsharedT)\(\s*["'`](\w+)/g,
      )) {
        if (removed.includes(m[1])) offenders.push(`${file}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
