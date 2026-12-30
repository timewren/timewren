import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api-error";
import { serverFetch } from "../server-connection";
import { trpcMutation, trpcQuery } from "./client";

const sdk = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  init: vi.fn(),
  breadcrumbsIntegration: vi.fn((options: object) => ({
    name: "Breadcrumbs",
    ...options,
  })),
}));
vi.mock("@sentry/browser", () => sdk);
vi.mock("../server-connection", () => ({ serverFetch: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => ({ version: "2.9.1" }) },
    storage: {
      local: { get: async () => ({ extensionToken: "private-token" }) },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  [new TypeError("Failed to fetch (timetrack.dk)"), "network"],
  [new TypeError("Failed to fetch"), "network"],
  [new TypeError("NetworkError when attempting to fetch resource."), "network"],
  [
    new TypeError(
      "NetworkError when attempting to fetch resource. (timetrack.dk)",
    ),
    "network",
  ],
  [new DOMException("Aborted", "AbortError"), "timeout"],
] as const)("keeps %s in the UI and breadcrumbs only", async (error, kind) => {
  vi.mocked(serverFetch).mockRejectedValue(error);
  await expect(trpcQuery("timer.get")).rejects.toMatchObject({ kind });
  await expect(trpcMutation("timer.stop", {})).rejects.toMatchObject({ kind });
  expect(sdk.captureException).not.toHaveBeenCalled();
  expect(sdk.addBreadcrumb).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(sdk.addBreadcrumb.mock.calls)).not.toContain(
    "private-token",
  );
});

it.each([
  ["Ikke nok timer tilbage på klippekortet. Tilgængelige timer: 1", undefined],
  ["Insufficient hours", "PREPAID_DEDUCTION_FAILED"],
])("preserves prepaid rejection %s", async (message, appCode) => {
  vi.mocked(serverFetch).mockResolvedValue(
    Response.json(
      { error: { json: { message, data: { appCode } } } },
      { status: 400 },
    ),
  );
  await expect(trpcMutation("time.create", {})).rejects.toMatchObject({
    message,
    status: 400,
  });
  expect(sdk.captureException).not.toHaveBeenCalled();
});

it.each([400, 503])(
  "groups HTTP %i by procedure and status",
  async (status) => {
    vi.mocked(serverFetch).mockResolvedValue(new Response("", { status }));
    await expect(trpcQuery("timer.get")).rejects.toMatchObject({ status });
    expect(sdk.captureException).toHaveBeenCalledWith(
      expect.any(ApiError),
      expect.objectContaining({
        tags: {
          procedure: "timer.get",
          method: "query",
          brand: "timetrack",
          kind: "http",
          status: String(status),
        },
        fingerprint: [
          "extension-api",
          "query",
          "timer.get",
          "http",
          String(status),
        ],
      }),
    );
  },
);

it("tags the stable error code of the server", async () => {
  vi.mocked(serverFetch).mockResolvedValue(
    Response.json(
      { error: { json: { message: "x", data: { appCode: "LIMIT_REACHED" } } } },
      { status: 400 },
    ),
  );
  await expect(trpcQuery("timer.get")).rejects.toMatchObject({ status: 400 });
  expect(sdk.captureException).toHaveBeenCalledWith(
    expect.any(ApiError),
    expect.objectContaining({
      tags: expect.objectContaining({ appCode: "LIMIT_REACHED" }),
    }),
  );
});

it("filters uncaught transport errors but preserves background bugs and manifest release", async () => {
  vi.resetModules();
  vi.stubEnv("VITE_SENTRY_DSN", "https://public@example.invalid/1");
  const { initSentry } = await import("../lib/sentry");
  const { ApiError: CurrentError } = await import("../lib/api-error");
  initSentry("background");
  await Promise.resolve();
  const options = sdk.init.mock.calls[0][0];
  expect(options.release).toBe("timetrack-extension@2.9.1");
  expect(options.integrations[0]).toEqual({
    name: "Breadcrumbs",
    dom: false,
  });
  expect(
    options.beforeBreadcrumb({ category: "console", message: "a line" }),
  ).toBeNull();
  expect(
    options.beforeBreadcrumb({ category: "api", message: "a call" }),
  ).not.toBeNull();
  const send = (originalException: Error) =>
    options.beforeSend({}, { originalException });
  expect(
    await send(new TypeError("Failed to fetch (timetrack.dk)")),
  ).toBeNull();
  expect(await send(new CurrentError("timeout", "timeout"))).toBeNull();
  expect(await send(new CurrentError("server", "http", 502))).toMatchObject({
    tags: { brand: "timetrack", extensionContext: "background" },
  });
  expect(
    await send(new TypeError("Cannot read properties of null")),
  ).not.toBeNull();
});

it("tags TimeWren popup errors with the build brand and preserves request tags", async () => {
  vi.stubGlobal("__EXT_BRAND__", "timewren");
  vi.resetModules();
  vi.stubEnv("VITE_SENTRY_DSN", "https://public@example.invalid/1");
  const { initSentry } = await import("../lib/sentry");
  initSentry("popup");
  await Promise.resolve();
  const { beforeSend } = sdk.init.mock.calls[0][0];
  const send = (tags = {}) => beforeSend({ tags }, {});
  expect(sdk.init.mock.calls[0][0].release).toBe("timewren-extension@2.9.1");
  expect(await send()).toMatchObject({ tags: { brand: "timewren" } });
  const apiUrl = "https://selfhost.example.org";
  vi.stubGlobal("chrome", {
    permissions: { contains: async () => true },
    storage: {
      local: {
        get: async () => ({
          extensionSettings: { apiUrl },
          approvedServerOrigin: apiUrl,
        }),
      },
    },
  });
  expect(await send()).toMatchObject({
    tags: { brand: "timewren", extensionContext: "popup" },
  });
  expect(await send({ brand: "timetrack" })).toMatchObject({
    tags: { brand: "timetrack" },
  });
});
