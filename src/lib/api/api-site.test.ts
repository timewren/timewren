import { beforeEach, describe, expect, it, vi } from "vitest";

// Discovery-dokumenterne pr. host. TimeTrack-svarene er låst med snapshots,
// så TimeWren-varianten aldrig ændrer det, eksisterende klienter læser.
const oauthConfig = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/auth", () => ({
  authForHost: (host: string) => ({
    api: { getOAuthServerConfig: () => oauthConfig(host) },
  }),
}));

type Handler = (request: Request) => Response | Promise<Response>;

async function get(route: string, host: string): Promise<Response> {
  const handlers: Record<string, () => Promise<{ GET: Handler }>> = {
    "/api/v1/llms.txt": () => import("@/app/api/v1/llms.txt/route"),
    "/api/v1/openapi.json": () => import("@/app/api/v1/openapi.json/route"),
    "/api/v1/docs": () => import("@/app/api/v1/docs/route"),
    "/.well-known/mcp/server-card.json": () =>
      import("@/app/.well-known/mcp/server-card.json/route"),
    "/.well-known/api-catalog": () =>
      import("@/app/.well-known/api-catalog/route"),
    "/.well-known/agent-skills/index.json": () =>
      import("@/app/.well-known/agent-skills/index.json/route"),
    "/.well-known/timetrack.json": () =>
      import("@/app/.well-known/timetrack.json/route"),
    "/.well-known/oauth-protected-resource/api/v1/mcp": () =>
      import("@/app/.well-known/oauth-protected-resource/[[...path]]/route"),
    "/.well-known/oauth-authorization-server/api/auth": () =>
      import("@/app/.well-known/oauth-authorization-server/[[...path]]/route"),
  };
  const { GET } = await handlers[route]();
  return GET(
    new Request(`http://internal:3000${route}`, { headers: { host } }),
  );
}

const DOCUMENTS = [
  "/api/v1/llms.txt",
  "/api/v1/openapi.json",
  "/api/v1/docs",
  "/.well-known/mcp/server-card.json",
  "/.well-known/api-catalog",
  "/.well-known/agent-skills/index.json",
  "/.well-known/timetrack.json",
];
const OAUTH_METADATA = [
  "/.well-known/oauth-protected-resource/api/v1/mcp",
  "/.well-known/oauth-authorization-server/api/auth",
];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_BRAND", "timetrack");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
  vi.stubEnv("MULTIBRAND_ENABLED", "1");
  vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
  vi.stubEnv("BRANDS_CONFIG", "");
  oauthConfig.mockImplementation(async (host: string) => ({
    issuer: host.includes("timewren.com")
      ? "https://timewren.com/api/auth"
      : "https://app.timetrack.dk/api/auth",
  }));
  return () => vi.unstubAllEnvs();
});

describe("discovery-dokumenter på en TimeWren-host", () => {
  it.each(DOCUMENTS)("%s nævner kun TimeWren", async (route) => {
    const res = await get(route, "timewren.com");
    expect(res.status).toBe(200);
    const body = await res.text();
    // protocol er kontraktens navn og ens for alle brands.
    const text = body.replace('"protocol":"timetrack"', "");
    expect(text).toContain("https://timewren.com");
    expect(text).not.toMatch(/timetrack/i);
  });

  it("www- og app-hosten peger på den primære host", async () => {
    for (const host of ["www.timewren.com", "app.timewren.com"]) {
      const card = await (
        await get("/.well-known/mcp/server-card.json", host)
      ).json();
      expect(card.transport.url).toBe("https://timewren.com/api/v1/mcp");
    }
  });

  it("MCP-kortet tilbyder TimeWrens egen OAuth og API-nøgle", async () => {
    const card = await (
      await get("/.well-known/mcp/server-card.json", "timewren.com")
    ).json();
    expect(card.authentication).toMatchObject({
      type: "oauth2",
      authorizationServer: "https://timewren.com/api/auth",
      protectedResourceMetadata:
        "https://timewren.com/.well-known/oauth-protected-resource/api/v1/mcp",
      alternatives: [{ type: "bearer" }],
    });
  });

  it.each(OAUTH_METADATA)("%s peger på TimeWren", async (route) => {
    const res = await get(route, "timewren.com");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("https://timewren.com/api/auth");
    expect(text).not.toMatch(/timetrack/i);
  });
});

describe("TimeTrack er uændret", () => {
  it.each(["app.timetrack.dk", "localhost:3000"])("på %s", async (host) => {
    for (const route of [...DOCUMENTS, ...OAUTH_METADATA]) {
      const res = await get(route, host);
      expect(res.status, route).toBe(200);
      let body = await res.text();
      if (route === "/api/v1/openapi.json") {
        const { info, servers } = JSON.parse(body);
        body = JSON.stringify({ info, servers });
      }
      body = body.replace(/"serverVersion":"[^"]*"/, '"serverVersion":"x"');
      expect(body).toMatchSnapshot(route);
    }
  });

  it("uden flagene giver TimeWren-hosten samme svar som før", async () => {
    vi.stubEnv("TIMEWREN_APP_ENABLED", "");
    const card = await (
      await get("/.well-known/mcp/server-card.json", "timewren.com")
    ).json();
    expect(card.authentication.type).toBe("oauth2");
    expect(card.transport.url).toBe("https://app.timetrack.dk/api/v1/mcp");
  });
});

describe("selvhost (NEXT_PUBLIC_BRAND=timewren)", () => {
  it("bruger instansens egen adresse og beholder OAuth", async () => {
    vi.stubEnv("NEXT_PUBLIC_BRAND", "timewren");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://tid.example.org");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "");
    vi.stubEnv("MULTIBRAND_ENABLED", "");
    const llms = await (
      await get("/api/v1/llms.txt", "tid.example.org")
    ).text();
    expect(llms).toContain("# TimeWren API");
    expect(llms).toContain("https://tid.example.org/api/v1");
    expect(llms).not.toMatch(/timetrack/i);
    const meta = await (await get(OAUTH_METADATA[0], "tid.example.org")).json();
    expect(meta).toMatchObject({
      resource: "https://tid.example.org/api/v1/mcp",
      authorization_servers: ["https://tid.example.org/api/auth"],
      resource_name: "TimeWren MCP",
    });
  });
});
