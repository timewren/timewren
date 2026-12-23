/**
 * INTEGRATION: MCP OAuth on TimeWren Cloud. A client that only knows
 * https://timewren.com/api/v1/mcp finds TimeWren's own authorization server
 * and gets a token that works on timewren.com and nowhere else. Runs the real
 * src/lib/auth.ts and routes with the Host header, as in production.
 *
 * Runs only with TEST_DATABASE_URL (see src/test/test-db.ts).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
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
  process.env.REQUIRE_EMAIL_VERIFICATION = "false";
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  delete process.env.MAIL_TRANSPORT;
  return { db: undefined as unknown };
});
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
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
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/auth/admin-bootstrap", () => ({ bootstrapAdmin: vi.fn() }));
vi.mock("@/lib/email/welcome", () => ({ sendWelcomeEmail: vi.fn() }));
vi.mock("@/lib/email/drip", () => ({ sendDripWelcomeEmail: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_opts: unknown, fn: () => unknown) => fn()),
  captureException: vi.fn(),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));

import * as schema from "@/lib/db/schema";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

describe.skipIf(!TEST_DATABASE_URL)("MCP OAuth per brand", () => {
  const run = randomUUID().slice(0, 8);
  const testDb = isolatedTestDatabase();
  const pg = testPostgres({ max: 2, database: testDb.name });
  h.db = drizzle(pg, { schema });

  beforeAll(async () => {
    await testDb.create();
    await connectTestDb(pg);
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

  const jar = new Map<string, string>();

  /** A request as the proxy passes it on: internal URL, public Host. */
  async function call(
    url: string,
    init: { json?: unknown; form?: Record<string, string> } = {},
  ): Promise<Response> {
    const { host, origin, pathname, search } = new URL(url);
    const headers = new Headers({
      host,
      origin,
      "x-forwarded-for": "10.9.8.7",
    });
    if (jar.size > 0) {
      headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    }
    let body: string | undefined;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      headers.set("accept", "application/json");
      body = JSON.stringify(init.json);
    }
    if (init.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(init.form).toString();
    }
    const { GET, POST } = await import("@/app/api/auth/[...all]/route");
    const res = await (body ? POST : GET)(
      new Request(`https://${host}${pathname}${search}`, {
        method: body ? "POST" : "GET",
        headers,
        body,
      }),
    );
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const i = pair.indexOf("=");
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }

  const wellKnown = async (
    document: "oauth-protected-resource" | "oauth-authorization-server",
    host: string,
  ) => {
    const { GET } =
      document === "oauth-protected-resource"
        ? await import(
            "@/app/.well-known/oauth-protected-resource/[[...path]]/route"
          )
        : await import(
            "@/app/.well-known/oauth-authorization-server/[[...path]]/route"
          );
    const res = await GET(
      new Request(`http://internal:3000/.well-known/${document}`, {
        headers: { host },
      }),
    );
    expect(res.status).toBe(200);
    return res.json();
  };

  it("connects a client from the MCP address alone", async () => {
    const mcpUrl = "https://timewren.com/api/v1/mcp";
    const { POST: mcpPost } = await import("@/app/api/v1/mcp/route");
    const unauthorized = await mcpPost(
      new Request("http://internal:3000/api/v1/mcp", {
        method: "POST",
        headers: { host: "timewren.com", "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://timewren.com/.well-known/oauth-protected-resource/api/v1/mcp"',
    );

    const resource = await wellKnown(
      "oauth-protected-resource",
      "timewren.com",
    );
    expect(resource).toMatchObject({
      resource: mcpUrl,
      authorization_servers: ["https://timewren.com/api/auth"],
      resource_name: "TimeWren MCP",
    });
    const server = await wellKnown(
      "oauth-authorization-server",
      "timewren.com",
    );
    expect(server.issuer).toBe("https://timewren.com/api/auth");
    expect(JSON.stringify(server)).not.toMatch(/timetrack/i);

    const email = `mcp-${run}@example.test`;
    const signUp = await call("https://timewren.com/api/auth/sign-up/email", {
      json: { email, password: `pw-${run}-Aa1!`, name: "Test" },
    });
    expect(signUp.status).toBe(200);
    const [user] = await pg`SELECT id FROM "user" WHERE email = ${email}`;
    // Connecting an app takes a trial or a paid plan, as on TimeTrack.
    await pg`DELETE FROM subscriptions WHERE user_id = ${user.id}`;
    await pg`
      INSERT INTO subscriptions
        (user_id, organization_id, billing_cycle, status, is_trial, trial_ends_at)
      SELECT ${user.id}, organization_id, 'monthly', 'trialing', true,
             now() + interval '7 days'
      FROM members WHERE user_id = ${user.id}`;

    const registered = await call(server.registration_endpoint, {
      json: {
        client_name: "Claude",
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    });
    expect(registered.status).toBe(201);
    const { client_id } = (await registered.json()) as { client_id: string };

    const verifier = randomBytes(32).toString("base64url");
    const authorize = await call(
      `${server.authorization_endpoint}?${new URLSearchParams({
        response_type: "code",
        client_id,
        redirect_uri: REDIRECT_URI,
        scope: "clients:read offline_access",
        state: "xyz",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
        resource: mcpUrl,
      })}`,
    );
    expect(authorize.status).toBe(302);
    const consentPage = new URL(
      authorize.headers.get("location") ?? "",
      "https://timewren.com",
    );
    expect(consentPage.origin + consentPage.pathname).toBe(
      "https://timewren.com/auth/oauth/consent",
    );
    const consent = await call("https://timewren.com/api/auth/oauth2/consent", {
      json: { accept: true, oauth_query: consentPage.search.slice(1) },
    });
    expect(consent.status).toBe(200);
    const { url } = (await consent.json()) as { url: string };

    const exchanged = await call(server.token_endpoint, {
      form: {
        grant_type: "authorization_code",
        code: new URL(url).searchParams.get("code") ?? "",
        redirect_uri: REDIRECT_URI,
        client_id,
        code_verifier: verifier,
        resource: mcpUrl,
      },
    });
    expect(exchanged.status).toBe(200);
    const { access_token } = (await exchanged.json()) as {
      access_token: string;
    };

    const { verifyMcpToken } = await import("@/lib/api/mcp-auth");
    const userOn = async (host: string) =>
      (
        await verifyMcpToken(
          new Request("http://internal:3000/api/v1/mcp", {
            headers: { host },
          }),
          access_token,
        )
      )?.extra?.userId;
    expect(await userOn("timewren.com")).toBe(user.id);
    expect(await userOn("app.timetrack.dk")).toBeUndefined();

    // Issued for TimeWren's address: refused on TimeTrack whoever owns it.
    await pg`UPDATE "user" SET brand = 'timetrack' WHERE id = ${user.id}`;
    expect(await userOn("app.timetrack.dk")).toBeUndefined();
  });

  it("leaves TimeTrack's own discovery as it was", async () => {
    expect(
      await wellKnown("oauth-protected-resource", "app.timetrack.dk"),
    ).toMatchObject({
      resource: "https://app.timetrack.dk/api/v1/mcp",
      authorization_servers: ["https://app.timetrack.dk/api/auth"],
      resource_name: "TimeTrack MCP",
    });
    const server = await wellKnown(
      "oauth-authorization-server",
      "app.timetrack.dk",
    );
    expect(server.issuer).toBe("https://app.timetrack.dk/api/auth");
  });
});
