/**
 * Dineros callback har ingen session: kontoen kommer fra en cookie, som
 * afsenderen selv kan skrive. Kun en værdi, /start har signeret til netop
 * dette flow, må bruges.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ save: vi.fn(), getSession: vi.fn() }));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/db", () => ({
  db: { delete: () => ({ where: async () => undefined }) },
}));
vi.mock("@/lib/integrations/dinero-oauth", () => ({
  buildDineroAuthorizationRequest: () => ({
    url: "https://connect.visma.com/authorize",
    state: "state-1",
    nonce: "nonce-1",
    codeVerifier: "pkce-1",
  }),
  isDineroOAuthConfigured: () => true,
  exchangeDineroCodeForTokens: async () => ({
    accessToken: "a",
    refreshToken: "r",
    expiresIn: 3600,
  }),
  fetchDineroOrganizations: async () => [{ id: 1, name: "Test", isPro: true }],
  saveDineroConnection: mocks.save,
  verifyDineroIdToken: async () => undefined,
}));

const { GET: start } = await import("./start/route");
const { POST: callback } = await import("./callback/route");

const BASE = "https://app.example.test/api/integrations/dinero";

function postCallback(cookies: Record<string, string>) {
  return callback(
    new NextRequest(`${BASE}/callback`, {
      method: "POST",
      headers: {
        host: "app.example.test",
        "content-type": "application/x-www-form-urlencoded",
        cookie: Object.entries(cookies)
          .map(([name, value]) => `${name}=${value}`)
          .join("; "),
      },
      body: new URLSearchParams({
        code: "code",
        id_token: "id",
        state: cookies.dinero_oauth_state,
      }),
    }),
  );
}

async function startFlow() {
  const res = await start(
    new NextRequest(`${BASE}/start`, { headers: { host: "app.example.test" } }),
  );
  return Object.fromEntries(
    res.cookies.getAll().map((c) => [c.name, c.value]),
  ) as Record<string, string>;
}

describe("Dinero OAuth: kontoen i cookien", () => {
  beforeEach(() => {
    mocks.save.mockReset();
    mocks.getSession.mockResolvedValue({ user: { id: "user-1" } });
    vi.stubEnv("BETTER_AUTH_SECRET", "test-hemmelighed");
  });

  it("gemmer forbindelsen på den konto, der startede flowet", async () => {
    const res = await postCallback(await startFlow());
    expect(res.headers.get("location")).toContain("success=dinero_connected");
    expect(mocks.save.mock.calls[0][1]).toBe("user-1");
  });

  it("afviser et bart konto-id, afsenderen selv har skrevet", async () => {
    const cookies = await startFlow();
    const res = await postCallback({ ...cookies, dinero_oauth_uid: "offer" });
    expect(res.headers.get("location")).toContain("error=missing_session");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("afviser en signatur flyttet til en anden konto eller state", async () => {
    const cookies = await startFlow();
    const signature = cookies.dinero_oauth_uid.split(".").at(-1);
    await postCallback({
      ...cookies,
      dinero_oauth_uid: `offer.${signature}`,
    });
    await postCallback({ ...cookies, dinero_oauth_state: "state-2" });
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
