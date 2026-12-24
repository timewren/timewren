import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BaseIntegration,
  fetchWithTimeout,
  INTEGRATION_REQUEST_TIMEOUT_MS,
  IntegrationAuthError,
} from "@/lib/integrations/base";

class TestIntegration extends BaseIntegration {
  protected integrationName = "Test";

  testConnection() {
    return Promise.resolve("active" as const);
  }

  request(): Promise<string> {
    return this.fetchWithRetry(
      "https://example.test/protected",
      { headers: {} },
      async () => "ok",
    );
  }

  create(): Promise<unknown> {
    return this.fetchWithRetry(
      "https://example.test/invoices",
      { method: "POST", body: "{}" },
      (response) => response.json(),
    );
  }
}

describe("BaseIntegration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves auth errors so tRPC can turn them into user-facing errors", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("Unauthorized", {
          status: 401,
          statusText: "Unauthorized",
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(new TestIntegration().request()).rejects.toMatchObject({
      name: "IntegrationAuthError",
      statusCode: 401,
    });
    await expect(new TestIntegration().request()).rejects.toBeInstanceOf(
      IntegrationAuthError,
    );
  });
});

describe("forbindelsestest mod regnskabssystemer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function hangingFetch() {
    return vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
  }

  it("giver op efter en timeout i stedet for at hænge, når API'et ikke svarer", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", hangingFetch());
    const { BillyIntegration } = await import("@/lib/integrations/billy");
    const { DineroIntegration } = await import("@/lib/integrations/dinero");
    const { EconomicIntegration } = await import("@/lib/integrations/economic");

    const results = Promise.all([
      new BillyIntegration("key").testConnection(),
      new DineroIntegration("key", "org").testConnection(),
      new EconomicIntegration("secret", "grant").testConnection(),
    ]);
    await vi.advanceTimersByTimeAsync(INTEGRATION_REQUEST_TIMEOUT_MS);

    expect(await results).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
  });

  /** Headers arrive at once, the body never ends. Aborting errors the body. */
  function stalledBody(status: number) {
    return vi.fn(
      async (_url: string, init?: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("<ht"));
              init?.signal?.addEventListener("abort", () =>
                controller.error(new DOMException("aborted", "AbortError")),
              );
            },
          }),
          { status },
        ),
    );
  }

  /** The outcome so far, so a call that hangs fails instead of timing out. */
  async function outcomeAfter(pending: Promise<unknown>, ms: number) {
    let outcome: unknown = "still waiting";
    pending.then(
      (value) => {
        outcome = value;
      },
      (error) => {
        outcome = error;
      },
    );
    await vi.advanceTimersByTimeAsync(ms);
    return outcome;
  }

  it("a 403 whose body never ends is unavailable after the deadline", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", stalledBody(403));
    const { BillyIntegration } = await import("@/lib/integrations/billy");
    const { DineroIntegration } = await import("@/lib/integrations/dinero");
    const { EconomicIntegration } = await import("@/lib/integrations/economic");

    const results = Promise.all([
      new BillyIntegration("key").testConnection(),
      new DineroIntegration("key", "org").testConnection(),
      new EconomicIntegration("secret", "grant").testConnection(),
    ]);

    expect(await outcomeAfter(results, INTEGRATION_REQUEST_TIMEOUT_MS)).toEqual(
      ["unavailable", "unavailable", "unavailable"],
    );
  });

  it.each([520, 522])("TimeOps: a %i is an outage", async (status) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status })),
    );
    const { TimeOpsClient } = await import("@/lib/integrations/timeops");

    expect(await new TimeOpsClient("key").testConnectionDetailed()).toEqual({
      ok: false,
      reason: "unavailable",
      detail: "TimeOps svarer ikke lige nu. Prøv igen om lidt.",
    });
  });

  it("fetchWithRetry: a 403 whose body never ends is not a refused login", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", stalledBody(403));

    expect(
      await outcomeAfter(new TestIntegration().request(), 30_000),
    ).toMatchObject({ code: "UNAVAILABLE" });
  });

  it("fetchWithRetry: the deadline covers the body of a success, and a POST is not repeated", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = stalledBody(200);
    vi.stubGlobal("fetch", fetchMock);

    expect(
      await outcomeAfter(new TestIntegration().create(), 30_000),
    ).toMatchObject({ code: "NETWORK_ERROR" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetchWithTimeout afbryder kaldet efter fristen", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hangingFetch());

    const pending = fetchWithTimeout("https://example.test", {}, 1_000).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(((await pending) as Error).name).toBe("AbortError");
  });

  it("fetchWithTimeout: a finished call does not keep the process alive", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("ok")),
    );

    await fetchWithTimeout("https://example.test");

    expect(timers.mock.results[0].value.hasRef()).toBe(false);
  });
});
