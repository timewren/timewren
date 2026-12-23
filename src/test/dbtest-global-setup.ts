/** globalSetup for `*.dbtest.ts`: fjerner workernes databaser efter kørslen. */
import type { TestProject } from "vitest/node";
import { dbTestsEnabled, dropWorkerDatabases } from "./dbtest-databases";

export default function setup(project: TestProject) {
  if (!dbTestsEnabled()) return;
  const url = process.env.DATABASE_URL as string;
  const workers = Number(project.config.maxWorkers);
  return () => dropWorkerDatabases(url, workers);
}
