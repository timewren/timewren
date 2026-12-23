/** Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md). */
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { databaseClientOptions } from "../client-options";

const url = process.env.DATABASE_URL ?? "";

describe.skipIf(process.env.TT_DB_TESTS !== "1")("database limits", () => {
  it("stops a slow query, and the connection can be used again", async () => {
    const sql = postgres(url, {
      ...databaseClientOptions({
        DATABASE_POOL_MAX: "1",
        DATABASE_STATEMENT_TIMEOUT_MS: "200",
        DATABASE_LOCK_TIMEOUT_MS: "100",
      }),
    });
    try {
      const [before] = await sql`select pg_backend_pid() as pid`;
      await expect(sql`select pg_sleep(5)`).rejects.toMatchObject({
        code: "57014",
      });
      const [after] = await sql`
        select pg_backend_pid() as pid, current_setting('lock_timeout') as lock`;
      expect(after).toEqual({ pid: before.pid, lock: "100ms" });
    } finally {
      await sql.end();
    }
  });

  it("leaves PostgreSQL's own settings alone without variables", async () => {
    const sql = postgres(url, databaseClientOptions({}));
    try {
      const [row] = await sql`
        select current_setting('statement_timeout') as statement,
               current_setting('lock_timeout') as lock`;
      expect(row).toEqual({ statement: "0", lock: "0" });
    } finally {
      await sql.end();
    }
  });
});
