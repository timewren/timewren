import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tokenet må aldrig stå i en URL (#1303): queries er GET med input i
 * `?input=`, som havner i proxy- og adgangslogs. Det sendes i
 * `Authorization: Bearer` i stedet.
 */

const TOKEN = "tt_ext_hemmeligt_token";
const storage = new Map<string, unknown>([
  ["extensionToken", TOKEN],
  ["selectedOrgId", "org1"],
]);
vi.stubGlobal("chrome", {
  storage: {
    local: {
      get: async (keys: string[]) =>
        Object.fromEntries(
          keys.filter((k) => storage.has(k)).map((k) => [k, storage.get(k)]),
        ),
      set: async () => {},
      remove: async () => {},
    },
    onChanged: { addListener: () => {} },
  },
});

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../server-connection", () => ({ serverFetch: fetchMock }));
vi.mock("../config", () => ({
  apiBrand: () => "timetrack",
  resolveApiUrl: async () => "https://timetrack.dk/api/trpc",
}));
vi.mock("../lib/sentry", () => ({
  Sentry: { addBreadcrumb: () => {}, captureException: () => {} },
}));
vi.mock("../lib/update-state", () => ({
  markClientTooOld: async () => {},
  trackSave: <T>(fn: () => Promise<T>) => fn(),
}));

const { apiClient, trpcMutation, trpcQuery } = await import("./client");

function ok(json: unknown) {
  return new Response(JSON.stringify({ result: { data: { json } } }), {
    status: 200,
  });
}

function lastCall(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok({ ok: true }));
});

describe("extension-tokenet i Authorization-headeren (#1303)", () => {
  it("queries: tokenet står ikke i URL'en, men i headeren", async () => {
    await trpcQuery("extension.getTimeEntries", { limit: 5, token: "x" });
    const { url, init } = lastCall();
    expect(url).not.toContain(TOKEN);
    expect(decodeURIComponent(url)).not.toContain('"token"');
    const input = JSON.parse(new URL(url).searchParams.get("input") ?? "");
    expect(input).toEqual({ json: { organizationId: "org1", limit: 5 } });
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${TOKEN}`,
    );
  });

  it("validateToken og listOrganizations sender også kun headeren", async () => {
    fetchMock.mockImplementation(async () => ok({ valid: true, user: null }));
    await apiClient.validateToken(TOKEN);
    expect(lastCall().url).not.toContain(TOKEN);
    expect(
      (lastCall().init.headers as Record<string, string>).Authorization,
    ).toBe(`Bearer ${TOKEN}`);

    fetchMock.mockImplementation(async () => ok([]));
    await apiClient.listOrganizations(TOKEN);
    expect(lastCall().url).not.toContain(TOKEN);
    expect(
      (lastCall().init.headers as Record<string, string>).Authorization,
    ).toBe(`Bearer ${TOKEN}`);
  });

  it("mutationer: headeren, og tokenet kun i POST-body'en, ikke i URL'en", async () => {
    await trpcMutation("extension.updateTimerState", { isRunning: false });
    const { url, init } = lastCall();
    expect(url).toBe(
      "https://timetrack.dk/api/trpc/extension.updateTimerState",
    );
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(JSON.parse(init.body as string).json.token).toBe(TOKEN);
  });
});
