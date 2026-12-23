/**
 * INTEGRATION: en API-nøgle eller et OAuth-token gælder kun på kontoens eget
 * brand, ens for REST og MCP. Kører de rigtige opslag mod det fulde schema.
 *
 * Kører kun med TEST_DATABASE_URL (se src/test/test-db.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { NextRequest } from "next/server";
import {
  afterAll,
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

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.timetrack.dk";
  process.env.NEXT_PUBLIC_BRAND = "timetrack";
  return { db: undefined as unknown };
});
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const real = h.db as Record<string | symbol, unknown>;
        const value = real[prop];
        return typeof value === "function" ? value.bind(real) : value;
      },
    },
  ),
}));
vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_opts: unknown, fn: () => unknown) => fn()),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));

import * as schema from "@/lib/db/schema";
import { verifyMcpToken } from "./mcp-auth";
import { authenticateApiKey } from "./middleware";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const HOST = { timetrack: "app.timetrack.dk", timewren: "timewren.com" };
const BRANDS = ["timetrack", "timewren"] as const;
type Brand = (typeof BRANDS)[number];

describe.skipIf(!TEST_DATABASE_URL)("tokens pr. brand (integration)", () => {
  const run = randomUUID().slice(0, 8);
  const testDb = isolatedTestDatabase();
  const pg = testPostgres({ max: 2, database: testDb.name });
  h.db = drizzle(pg, { schema });

  const key = (brand: Brand) => `tk_live_${run}_${brand}`;
  const oauth = (brand: Brand) => `tt_at_${run}_${brand}`;

  beforeAll(async () => {
    await testDb.create();
    await connectTestDb(pg);
    await pg`INSERT INTO "oauthClient" ${pg({
      id: `c-${run}`,
      clientId: `client-${run}`,
      redirectUris: ["https://client.example/callback"],
    })}`;
    for (const brand of BRANDS) {
      const userId = `u-${run}-${brand}`;
      const orgId = `o-${run}-${brand}`;
      await pg`INSERT INTO "user" ${pg({
        id: userId,
        email: `${userId}@example.test`,
        name: "Person",
        emailVerified: true,
        brand,
      })}`;
      await pg`INSERT INTO organizations ${pg({
        id: orgId,
        name: "Org",
        slug: orgId,
        brand,
      })}`;
      await pg`INSERT INTO members ${pg({
        id: `m-${run}-${brand}`,
        user_id: userId,
        organization_id: orgId,
        role: "owner",
      })}`;
      await pg`INSERT INTO api_keys ${pg({
        id: `k-${run}-${brand}`,
        user_id: userId,
        organization_id: orgId,
        name: "Test",
        key_hash: sha256(key(brand)),
        key_prefix: "tk_live_test",
      })}`;
      await pg`INSERT INTO "oauthAccessToken" ${pg({
        id: `t-${run}-${brand}`,
        token: sha256(`${run}_${brand}`),
        clientId: `client-${run}`,
        userId,
        referenceId: orgId,
        scopes: ["time:read"],
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      })}`;
    }
  });

  beforeEach(() => {
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
    vi.stubEnv("BRANDS_CONFIG", "");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await pg.end();
    await testDb.drop();
  });

  const mcp = async (token: string, host: string) => {
    const info = await verifyMcpToken(
      new Request("http://internal:3000/api/v1/mcp", { headers: { host } }),
      token,
    );
    return info?.extra?.userId;
  };
  const rest = async (token: string, host: string) => {
    const result = await authenticateApiKey(
      new NextRequest("http://internal:3000/api/v1/me", {
        headers: { host, authorization: `Bearer ${token}` },
      }),
    );
    return "context" in result ? result.context.userId : result.error.status;
  };
  const other = (brand: Brand): Brand =>
    brand === "timetrack" ? "timewren" : "timetrack";

  it.each(BRANDS)("en %s-konto godkendes på sit eget brand", async (brand) => {
    const userId = `u-${run}-${brand}`;
    expect(await rest(key(brand), HOST[brand])).toBe(userId);
    expect(await mcp(key(brand), HOST[brand])).toBe(userId);
    expect(await mcp(oauth(brand), HOST[brand])).toBe(userId);
  });

  it.each(BRANDS)("en %s-nøgle afvises på det andet brand", async (brand) => {
    const host = HOST[other(brand)];
    expect(await rest(key(brand), host)).toBe(401);
    expect(await mcp(key(brand), host)).toBeUndefined();
  });

  it.each(BRANDS)(
    "et %s-OAuth-token afvises på det andet brand",
    async (brand) => {
      expect(await mcp(oauth(brand), HOST[other(brand)])).toBeUndefined();
    },
  );

  it("en afvist nøgle registreres ikke som brugt", async () => {
    await pg`UPDATE api_keys SET last_used_at = NULL`;
    await mcp(key("timewren"), HOST.timetrack);
    // Skrivningen er fire-and-forget; giv den tid til at nå databasen.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const [row] = await pg`
      SELECT last_used_at FROM api_keys WHERE id = ${`k-${run}-timewren`}`;
    expect(row.last_used_at).toBeNull();
  });

  it("uden flagene gælder nøgler på alle hosts som før", async () => {
    vi.stubEnv("TIMEWREN_APP_ENABLED", "");
    expect(await mcp(key("timewren"), HOST.timetrack)).toBe(
      `u-${run}-timewren`,
    );
  });
});
