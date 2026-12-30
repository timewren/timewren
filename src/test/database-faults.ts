import { AsyncLocalStorage } from "node:async_hooks";
import { PostgresJsPreparedQuery } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll } from "vitest";

/**
 * - `outage`: fra kald nr. `at` svarer databasen ikke mere
 * - `lost answer`: kald nr. `at` udføres, men svaret går tabt, og resten fejler
 * - `blip`: kun kald nr. `at` fejler
 */
export type FaultMode = "outage" | "lost answer" | "blip";
export const FAULT_MODES: FaultMode[] = ["outage", "lost answer", "blip"];

interface Fault {
  mode: FaultMode;
  at: number;
  calls: number;
  code: string;
}
const faults = new AsyncLocalStorage<Fault>();

async function query<T>(call: () => Promise<T>): Promise<T> {
  const fault = faults.getStore();
  if (!fault) return call();
  const nr = fault.calls++;
  if (nr < fault.at || (fault.mode === "blip" && nr > fault.at)) return call();
  if (fault.mode === "lost answer" && nr === fault.at) await call();
  throw Object.assign(new Error(`database: ${fault.code}`), {
    code: fault.code,
  });
}

/** Kaldes i en `describe`: databasen kan derefter afbrydes med `withFault`. */
export function installDatabaseFaults() {
  const { execute } = PostgresJsPreparedQuery.prototype;
  beforeAll(() => {
    PostgresJsPreparedQuery.prototype.execute = function (
      this: InstanceType<typeof PostgresJsPreparedQuery>,
      ...args: Parameters<typeof execute>
    ) {
      return query(() => execute.apply(this, args));
    };
  });
  afterAll(() => {
    PostgresJsPreparedQuery.prototype.execute = execute;
  });
}

/**
 * Kør `run` med en fejl ved kald nr. `at` (fra 0) til databasen. Kun `run`
 * rammes. `hit` er falsk, når der var færre kald.
 */
export async function withFault(
  mode: FaultMode,
  at: number,
  run: () => Promise<number>,
  code = "CONNECTION_CLOSED",
): Promise<{ status: number; hit: boolean }> {
  const fault: Fault = { mode, at, calls: 0, code };
  const status = await faults.run(fault, run);
  return { status, hit: fault.calls > at };
}
