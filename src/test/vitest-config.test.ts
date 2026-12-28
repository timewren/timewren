import { globSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Projekterne fra vitest.config.ts, læst med det env, testen har stubbet. */
async function projects() {
  vi.resetModules();
  const { default: config } = await import("../../vitest.config");
  const list = (config.test?.projects ?? []) as {
    test: { name: string; maxWorkers?: number };
  }[];
  return Object.fromEntries(list.map((p) => [p.test.name, p.test]));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it("spærrer kald ud af maskinen i begge konfigurationer", async () => {
  vi.resetModules();
  const guard = "./src/test/no-external-calls-setup.ts";
  const unit = (await import("../../vitest.config")).default;
  const database = (await import("../../vitest.dbtest.config")).default;
  expect(unit.test?.setupFiles).toContain(guard);
  expect(database.test?.setupFiles).toContain(guard);
});

describe("vitest.dbtest.config.ts", () => {
  async function dbtestConfig() {
    vi.resetModules();
    return (await import("../../vitest.dbtest.config")).default.test;
  }

  it("ignorerer et ugyldigt antal workers", async () => {
    vi.stubEnv("TT_DBTEST_WORKERS", undefined);
    const standard = (await dbtestConfig())?.maxWorkers;
    expect(standard).toBeGreaterThan(0);
    for (const value of ["", "0", "-1", "abc", "2.5"]) {
      vi.stubEnv("TT_DBTEST_WORKERS", value);
      expect((await dbtestConfig())?.maxWorkers, value).toBe(standard);
    }
    vi.stubEnv("TT_DBTEST_WORKERS", "7");
    expect((await dbtestConfig())?.maxWorkers).toBe(7);
  });

  it("kører hver database-test i præcis ét projekt", async () => {
    const list = ((await dbtestConfig())?.projects ?? []) as {
      test: { include: string[] };
    }[];
    const included = list.flatMap((p) => p.test.include).sort();
    expect(included).toEqual(
      globSync("src/**/*.dbtest.ts", { cwd: process.cwd() }).sort(),
    );
  });
});

describe("vitest.config.ts workers", () => {
  it("bruger vitests standard for unit-projektet uden TT_UNIT_MAX_WORKERS", async () => {
    vi.stubEnv("TT_UNIT_MAX_WORKERS", undefined);
    const { unit, integration } = await projects();
    expect(unit).not.toHaveProperty("maxWorkers");
    expect(integration.maxWorkers).toBe(2);
  });

  it("begrænser kun unit-projektet, når CI sætter TT_UNIT_MAX_WORKERS", async () => {
    vi.stubEnv("TT_UNIT_MAX_WORKERS", "3");
    const { unit, integration } = await projects();
    expect(unit.maxWorkers).toBe(3);
    expect(integration.maxWorkers).toBe(2);
  });

  it("ignorerer en ugyldig værdi i stedet for at give vitest NaN", async () => {
    for (const value of ["", "0", "-1", "abc", "4abc", "2.5"]) {
      vi.stubEnv("TT_UNIT_MAX_WORKERS", value);
      const { unit } = await projects();
      expect(unit, value).not.toHaveProperty("maxWorkers");
    }
  });
});
