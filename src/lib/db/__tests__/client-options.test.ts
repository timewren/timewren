import { describe, expect, it } from "vitest";
import { databaseClientOptions } from "../client-options";

const base = { max: 20, idle_timeout: 30, connect_timeout: 10 };

describe("databaseClientOptions", () => {
  it("keeps today's settings when nothing is set, empty or invalid", () => {
    expect(databaseClientOptions({})).toEqual(base);
    for (const value of ["", " ", "0", "-5", "1.5", "many"]) {
      expect(
        databaseClientOptions({
          DATABASE_POOL_MAX: value,
          DATABASE_STATEMENT_TIMEOUT_MS: value,
          DATABASE_LOCK_TIMEOUT_MS: value,
        }),
      ).toEqual(base);
    }
  });

  it("sets the pool size and each limit on its own", () => {
    expect(databaseClientOptions({ DATABASE_POOL_MAX: "8" }).max).toBe(8);
    expect(
      databaseClientOptions({ DATABASE_STATEMENT_TIMEOUT_MS: "30000" })
        .connection,
    ).toEqual({ statement_timeout: 30000 });
    expect(
      databaseClientOptions({ DATABASE_LOCK_TIMEOUT_MS: "5000" }).connection,
    ).toEqual({ lock_timeout: 5000 });
  });
});
