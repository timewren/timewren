import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDefiniteSendFailure } from "@/lib/invoices/provider-export-state";
import { mayHaveSucceeded } from "@/lib/invoices/uncertain-export";
import {
  BaseIntegration,
  IntegrationAuthError,
  IntegrationError,
} from "../base";
import { classifyTimeOpsError } from "../timeops";

class TestIntegration extends BaseIntegration {
  protected integrationName = "Test";
  constructor() {
    super({ baseDelay: 1, maxDelay: 2 });
  }
  testConnection() {
    return Promise.resolve("active" as const);
  }
  call(options: RequestInit) {
    return this.fetchWithRetry("https://api.example.com/x", options, (r) =>
      r.json(),
    );
  }
}

const json = (status: number) =>
  new Response(JSON.stringify({ ok: status < 400 }), { status });

describe("BaseIntegration.fetchWithRetry", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("retries a GET after a 503", async () => {
    fetchMock.mockResolvedValueOnce(json(503)).mockResolvedValueOnce(json(200));
    await expect(new TestIntegration().call({})).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a POST after a 503 (could create duplicates)", async () => {
    fetchMock.mockResolvedValue(json(503));
    await expect(
      new TestIntegration().call({ method: "POST", body: "{}" }),
    ).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a POST after a network error", async () => {
    fetchMock.mockRejectedValue(new Error("fetch failed"));
    await expect(
      new TestIntegration().call({ method: "POST", body: "{}" }),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("403", () => {
    const PAGE =
      "<html>\r\n<head><title>403 Forbidden</title></head>\r\n</html>";
    const answer = (body: string | null, type?: string) => async () =>
      new Response(body, {
        status: 403,
        headers: type ? { "content-type": type } : {},
      });
    const failure = (method: string, refresh?: () => Promise<boolean>) => {
      const integration = new TestIntegration();
      if (refresh) integration.setAuthRefresh(refresh);
      return integration.call({ method }).catch((e) => e);
    };

    it.each([
      [PAGE, "text/html"],
      [PAGE, undefined],
      ["\n<!DOCTYPE html><html></html>", "text/html; charset=utf-8"],
      ["<h1>Forbidden</h1>", "text/html"],
    ])(
      "a web page is an outage, not a refused login: %j %s",
      async (body, type) => {
        fetchMock.mockImplementation(answer(body, type));
        const refresh = vi.fn(async () => true);
        const error = await failure("GET", refresh);
        expect(error).toBeInstanceOf(IntegrationError);
        expect(error.message).toBe(
          "Test svarer ikke lige nu. Prøv igen om lidt.",
        );
        expect(refresh).not.toHaveBeenCalled();
        // Callers release links on 404 and ask for a new login on 401 and 403.
        expect(error.statusCode).toBeUndefined();
        expect(mayHaveSucceeded(error)).toBe(false);
        expect(isDefiniteSendFailure(error)).toBe(true);
        expect(classifyTimeOpsError(error).code).toBe("network");
      },
    );

    it.each(["POST", "PUT", "DELETE", "PATCH"])(
      "a %s that met a web page is not repeated",
      async (method) => {
        fetchMock.mockImplementation(answer(PAGE, "text/html"));
        await failure(method);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['{"message":"Forbidden"}', "application/json"],
      ['{"message":"Forbidden"}', "text/html"],
      ["", "text/html"],
      [null, undefined],
      ["Forbidden", "text/plain"],
      ["<Error><Code>AccessDenied</Code></Error>", "application/xml"],
    ])(
      "any other answer is still a refused login: %j %s",
      async (body, type) => {
        fetchMock.mockImplementation(answer(body, type));
        const error = await failure("GET");
        expect(error).toBeInstanceOf(IntegrationAuthError);
        expect(error.statusCode).toBe(403);
      },
    );

    it("401 is a refused login, also with a web page", async () => {
      fetchMock.mockImplementation(
        async () => new Response(PAGE, { status: 401 }),
      );
      expect(await failure("GET")).toBeInstanceOf(IntegrationAuthError);
    });
  });

  it("retries a POST after 429, since the call was not processed", async () => {
    fetchMock.mockResolvedValueOnce(json(429)).mockResolvedValueOnce(json(200));
    await expect(
      new TestIntegration().call({ method: "POST", body: "{}" }),
    ).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
