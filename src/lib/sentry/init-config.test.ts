import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// De tre init-filer (browser, server, edge) skal alle slå tracing, replay og
// persondata fra. Sentry mockes, så testen kun ser de options, filerne giver.
const on = vi.fn();
const init = vi.fn((_options: Record<string, unknown>) => ({ on }));
vi.mock("@sentry/nextjs", () => ({ init }));
vi.mock("@sentry/browser", () => ({
  BrowserClient: class {
    constructor(options: Record<string, unknown>) {
      init(options);
    }
    init() {}
    on = on;
  },
  getCurrentScope: () => ({ setClient() {} }),
  makeFetchTransport: vi.fn(),
  defaultStackParser: vi.fn(),
  globalHandlersIntegration: () => ({ name: "GlobalHandlers" }),
  dedupeIntegration: () => ({ name: "Dedupe" }),
  linkedErrorsIntegration: () => ({ name: "LinkedErrors" }),
  httpContextIntegration: () => ({ name: "HttpContext" }),
}));

const INIT_FILES = {
  browser: () => import("../../instrumentation-client"),
  server: () => import("../../../sentry.server.config"),
  edge: () => import("../../../sentry.edge.config"),
} as const;

beforeEach(() => {
  vi.resetModules();
  init.mockClear();
  on.mockClear();
  vi.stubGlobal("window", {
    location: { hostname: "timetrack.dk", origin: "https://timetrack.dk" },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(Object.entries(INIT_FILES))("Sentry.init i %s", (r, load) => {
  async function initOptions(): Promise<Record<string, unknown>> {
    await load();
    expect(init).toHaveBeenCalledTimes(1);
    return init.mock.calls[0][0];
  }

  it("renser alle hændelser som sidste led", async () => {
    await load();
    const [name, clean] = on.mock.calls[0];
    expect(name).toBe("beforeSendEvent");
    const event = { type: "feedback", request: { url: "/r/abc?q=1" } };
    clean(event);
    expect(event.request.url).toBe("/r/[Filtered]?[Filtered]");
  });

  it("tags each event with the host brand and build release", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_RELEASE", "timetrack@1.2.3-abc1234");
    vi.stubEnv("NEXT_PUBLIC_BRAND", "timetrack");
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    const options = await initOptions();
    expect(options.release).toBe("timetrack@1.2.3-abc1234");
    const send = options.beforeSend as (
      event: unknown,
      hint: object,
    ) => unknown;
    for (const brand of ["timewren", "timetrack"]) {
      const host = brand === "timewren" ? "timewren.com" : "timetrack.dk";
      window.location.hostname = host;
      const request = r === "browser" ? {} : { headers: { host } };
      expect(send({ request, tags: { existing: true } }, {})).toMatchObject({
        tags: { brand, existing: true },
      });
    }
  });

  it("slår al dataindsamling fra", async () => {
    const options = await initOptions();

    expect(options.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: {
        request: {
          allow: ["host", "rsc", "next-action", "next-router-state-tree"],
        },
        response: false,
      },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });

  it("sender kun brugerens id", async () => {
    const options = await initOptions();
    const integrations = options.integrations as { name?: string }[];
    expect(integrations.map((i) => i.name)).toContain("IdOnly");
  });

  it("sender hverken traces eller replay", async () => {
    const options = await initOptions();

    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options).not.toHaveProperty("tracesSampler");
    expect(options).not.toHaveProperty("replaysSessionSampleRate");
    expect(options).not.toHaveProperty("replaysOnErrorSampleRate");
    expect(options).not.toHaveProperty("traceLifecycle");
    // v11 kender ikke længere sendDefaultPii; dataCollection afgør alt.
    expect(options).not.toHaveProperty("sendDefaultPii");
    expect(options.sendClientReports).toBe(false);

    const integrations = (options.integrations ?? []) as { name?: string }[];
    expect(integrations.map((i) => i.name)).not.toContain("Replay");
  });

  // Fejlspor renser ikke fri tekst i URL'er (?q=, Referer) eller tokens i
  // stien, så hver runtime klipper dem selv før afsendelse.
  it("klipper query-strenge og tokens i beforeSend og beforeBreadcrumb", async () => {
    const options = await initOptions();
    const send = options.beforeSend as (e: unknown, h: object) => unknown;
    const crumb = options.beforeBreadcrumb as (b: unknown) => unknown;
    const token = "test-token-000000000000000000000";
    const sent = send(
      {
        request: {
          url: `https://timetrack.dk/portal/t/${token}?q=Hansens%20VVS`,
          query_string: "q=Hansens%20VVS",
          headers: {
            host: "timetrack.dk",
            Referer: "https://timetrack.dk/dashboard/clients?search=Hansen",
          },
        },
        exception: {
          values: [
            {
              type: "Error",
              value:
                "Failed query: select 1 from tasks where user_id = $1\nparams: user-abc",
            },
          ],
        },
      },
      {},
    );
    const text = JSON.stringify(sent);
    expect(text).not.toContain(token);
    expect(text).not.toContain("Hansen");
    expect(text).not.toContain("user-abc");
    expect(text).toContain("/portal/t/[Filtered]");
    expect(
      JSON.stringify(
        crumb({
          category: "navigation",
          data: { from: `/r/${token}`, to: "/dashboard?search=Hansen" },
        }),
      ),
    ).not.toMatch(/Hansen|test-token/);
  });

  // Servermodulerne logger rå fejl til konsollen (Grafana); de linjer må ikke
  // følge med en fejlrapport. Browseren beholder sine.
  it.runIf(r !== "browser")("sender ikke konsol-linjer med", async () => {
    const options = await initOptions();
    const crumb = options.beforeBreadcrumb as (b: unknown) => unknown;

    expect(
      crumb({ category: "console", message: "fejl for jens@hansen.invalid" }),
    ).toBeNull();
    expect(crumb({ category: "http" })).toEqual({ category: "http" });
  });
});

it("reloads stale chunks once across global handlers and drops repeated SDK events", async () => {
  const events = new EventTarget();
  const reload = vi.fn();
  const storage = new Map<string, string>();
  Object.assign(window, {
    addEventListener: events.addEventListener.bind(events),
    sessionStorage: {
      getItem: storage.get.bind(storage),
      setItem: storage.set.bind(storage),
    },
  });
  window.location.reload = reload;
  vi.stubEnv("NEXT_PUBLIC_SENTRY_BROWSER_ENABLED", "false");
  await INIT_FILES.browser();
  const error = new Error("Failed to load chunk /_next/static/chunks/a.js");
  events.dispatchEvent(
    Object.assign(new Event("unhandledrejection"), { reason: error }),
  );
  expect(reload).toHaveBeenCalledTimes(1);
  events.dispatchEvent(Object.assign(new Event("error"), { error }));
  const send = init.mock.calls[0][0].beforeSend as (
    event: object,
    hint: object,
  ) => unknown;
  expect(
    send({ exception: { values: [{ type: "ChunkLoadError" }] } }, {}),
  ).toBeNull();
  expect(send({}, { originalException: error })).toBeNull();
  expect(
    send({}, { originalException: new TypeError("invalid input") }),
  ).not.toBeNull();
  expect(reload).toHaveBeenCalledTimes(1);
});
