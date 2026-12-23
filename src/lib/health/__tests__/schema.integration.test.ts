import { readFileSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

// Kalder den rigtige rute mod en rigtig database: health må kun være grøn,
// når databasen har mindst de migrationer, koden er bygget med.
describe.skipIf(!process.env.TEST_DATABASE_URL)("/api/health schema", () => {
  const testDb = isolatedTestDatabase();
  const pg = testPostgres({ max: 1, database: testDb.name });
  const journal = JSON.parse(
    readFileSync("drizzle/meta/_journal.json", "utf8"),
  ) as { entries: { tag: string; when: number }[] };
  const newest = journal.entries.at(-1)?.when ?? 0;

  beforeAll(async () => {
    await testDb.create();
    await connectTestDb(pg);
    await pg`CREATE TABLE drizzle.saved AS SELECT * FROM drizzle.__drizzle_migrations`;
    const url = new URL(process.env.TEST_DATABASE_URL ?? "");
    url.pathname = testDb.name;
    vi.stubEnv("DATABASE_URL", url.toString());
  });

  beforeEach(() => {
    // Et godt svar huskes i processen; hver test skal starte forfra.
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const url = new URL(process.env.TEST_DATABASE_URL ?? "");
    url.pathname = testDb.name;
    vi.stubEnv("DATABASE_URL", url.toString());
    await pg`CREATE SCHEMA IF NOT EXISTS drizzle`;
    await pg`DROP TABLE IF EXISTS drizzle.__drizzle_migrations`;
    await pg`CREATE TABLE drizzle.__drizzle_migrations AS SELECT * FROM drizzle.saved`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await pg.end();
    await testDb.drop();
  });

  async function health() {
    const { GET } = await import("@/app/api/health/route");
    const response = await GET(new Request("http://localhost/api/health"));
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) };
  }

  it("is healthy when every bundled migration is applied", async () => {
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.checks.schema).toEqual({ status: "ok" });
  });

  it("answers 503 when the newest migration was not applied", async () => {
    await pg`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${newest}`;
    const { status, body, text } = await health();
    expect(status).toBe(503);
    expect(body.status).toBe("unhealthy");
    expect(body.checks.database).toEqual({ status: "ok" });
    expect(body.checks.schema).toEqual({ status: "behind" });
    // Offentligt endpoint: ingen migrationsnavne.
    expect(text).not.toContain(journal.entries.at(-1)?.tag);
  });

  it("recovers without a restart once the migration is applied", async () => {
    await pg`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${newest}`;
    expect((await health()).status).toBe(503);
    await pg`INSERT INTO drizzle.__drizzle_migrations SELECT * FROM drizzle.saved WHERE created_at = ${newest}`;
    expect((await health()).status).toBe(200);
  });

  it("stays healthy when the database is ahead (rollback, shared database)", async () => {
    await pg`INSERT INTO drizzle.__drizzle_migrations (id, hash, created_at) VALUES (99999, 'newer', ${newest + 1000})`;
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.checks.schema).toEqual({ status: "ok" });
  });

  it("answers 503 when a migration before the newest was skipped", async () => {
    // Drizzle runs only what is newer than the newest record, so a migration
    // with an older timestamp than one from another branch is never applied.
    const skipped = journal.entries.at(-2)?.when ?? 0;
    await pg`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${skipped}`;
    // As many rows as the journal has entries: counting would not find it.
    await pg`INSERT INTO drizzle.__drizzle_migrations (id, hash, created_at) VALUES (99999, 'other branch', ${newest + 1000})`;
    const { status, body } = await health();
    expect(status).toBe(503);
    expect(body.checks.schema).toEqual({ status: "behind" });
  });

  it("accepts gaps from before the 0160 checkpoint", async () => {
    // 0034 and 0037 have older timestamps than their predecessors, so Drizzle
    // skipped them on databases that were migrated step by step back then.
    const old = journal.entries
      .filter(({ tag }) => /^(0034|0037)_/.test(tag))
      .map(({ when }) => when);
    expect(old).toHaveLength(2);
    await pg`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ANY(${old}::bigint[])`;
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.checks.schema).toEqual({ status: "ok" });
  });

  it("answers 503 when no migration was ever recorded", async () => {
    await pg`TRUNCATE drizzle.__drizzle_migrations`;
    const { status, body } = await health();
    expect(status).toBe(503);
    expect(body.checks.schema).toEqual({ status: "behind" });
  });

  it("does not judge a database built with db:push (no migration table)", async () => {
    await pg`DROP TABLE drizzle.__drizzle_migrations`;
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.checks.schema).toEqual({ status: "unknown" });
  });

  it("can be switched off with HEALTH_SCHEMA_CHECK=off", async () => {
    vi.stubEnv("HEALTH_SCHEMA_CHECK", "off");
    await pg`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${newest}`;
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.checks.schema).toEqual({ status: "disabled" });
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "/api/health on an empty database",
  () => {
    const testDb = isolatedTestDatabase({ empty: true });

    beforeAll(async () => {
      await testDb.create();
      vi.resetModules();
      const url = new URL(process.env.TEST_DATABASE_URL ?? "");
      url.pathname = testDb.name;
      vi.stubEnv("DATABASE_URL", url.toString());
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await testDb.drop();
    });

    it("answers 503 when the first migration run never got started", async () => {
      const { GET } = await import("@/app/api/health/route");
      const response = await GET(new Request("http://localhost/api/health"));
      expect(response.status).toBe(503);
      expect((await response.json()).checks.schema).toEqual({
        status: "behind",
      });
    });
  },
);
