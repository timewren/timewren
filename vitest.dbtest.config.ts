import { globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// Prod kører UTC; timestamp-kolonnerne er zoneløse (#769). Sættes før
// workerne startes, så de arver den.
process.env.TZ = "UTC";

// Højst 3: CI-runnerne deler maskine med andre jobs og deres Postgres
// (docs/ci.md). TT_DBTEST_WORKERS=1 kører filerne én ad gangen.
const wanted = Number(process.env.TT_DBTEST_WORKERS || Number.NaN);
const maxWorkers =
  Number.isInteger(wanted) && wanted > 0
    ? wanted
    : Math.max(1, Math.min(3, availableParallelism() - 1));

/**
 * De længste filer først, så de ikke står alene tilbage på én worker til
 * sidst. Uden cache (CI) sorterer vitest efter filstørrelse, og
 * property-filerne er små.
 */
const LONGEST = [
  "timer-protocol-web.dbtest.ts",
  "timer-protocol-mixed.dbtest.ts",
  "ext/__tests__/import.dbtest.ts",
];

class LongestFirst extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    const rank = (file: TestSpecification) => {
      const i = LONGEST.findIndex((name) => file.moduleId.endsWith(name));
      return i === -1 ? LONGEST.length : i;
    };
    return (await super.sort(files)).sort((a, b) => rank(a) - rank(b));
  }
}

/**
 * App-routeren koster 5-10 s CPU at indlæse, mere end de fleste filers tests.
 * Filer uden mocks, falske timere og ændringer af process.env deler derfor
 * den indlæste modulgraf (og databasen) med de andre på samme worker. Alle
 * andre filer får deres egen proces og en frisk database.
 */
const files = globSync("src/**/*.dbtest.ts", { cwd: __dirname });
const NEEDS_OWN_PROCESS = /\bvi\.|process\.env\.\w+\s*(\|\||\?\?)?=[^=]/;

/**
 * Filer, der måler rigtig tid mod databasen. De kører én ad gangen efter alle
 * andre, så naboernes belastning ikke gør dem røde.
 */
const timing = [
  "src/lib/db/__tests__/external-calls.dbtest.ts",
  "src/lib/db/__tests__/pool-in-transaction.dbtest.ts",
  "src/lib/stability/__tests__/db-pressure.dbtest.ts",
];
const parallel = files.filter((file) => !timing.includes(file));
const ownProcess = parallel.filter((file) =>
  NEEDS_OWN_PROCESS.test(readFileSync(resolve(__dirname, file), "utf8")),
);

/**
 * Database-tests (`*.dbtest.ts`) — holdt ude af `npm run test:unit`. Kræver
 * TT_DB_TESTS=1 og DATABASE_URL til en kasseret database med repoets schema.
 * Filerne kører mod kopier af den (src/test/dbtest-databases.ts).
 * Se docs/testing/timer-model-tests.md.
 */
export default defineConfig({
  test: {
    environment: "node",
    // Som vitest.config.ts: testene dækker TimeTrack Cloud, hvor planer og
    // grænser gælder (#962).
    env: {
      ALUNTA_API_KEY: "test-billing-enabled",
      // Som vitest.config.ts: signering (fx synk-latensens nøgle) kræver den
      BETTER_AUTH_SECRET: "test-only-signing-secret",
    },
    projects: [
      {
        extends: true,
        test: { name: "own-process", include: ownProcess },
      },
      {
        extends: true,
        test: {
          name: "shared",
          include: parallel.filter((file) => !ownProcess.includes(file)),
          isolate: false,
        },
      },
      {
        extends: true,
        test: {
          name: "timing",
          include: timing,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    maxWorkers,
    globalSetup: ["./src/test/dbtest-global-setup.ts"],
    setupFiles: [
      "./src/test/dbtest-setup.ts",
      "./src/test/no-external-calls-setup.ts",
    ],
    sequence: { sequencer: LongestFirst },
    // Under CI-jobbets 15 min, så en test, der hænger i jobbets første halvdel,
    // fejler med sit navn. Hænger den senere, aflyses jobbet først.
    testTimeout: 8 * 60_000,
    // Over DATABASE_CONNECT_TIMEOUT (60 s i CI), som integration-projektet.
    hookTimeout: 90_000,
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
});
