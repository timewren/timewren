import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isDefiniteSendFailure,
  isProviderNotFound,
} from "@/lib/invoices/provider-export-state";
import { mayHaveSucceeded } from "@/lib/invoices/uncertain-export";
import {
  BaseIntegration,
  IntegrationAuthError,
  IntegrationError,
  isProviderOutage,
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
  test() {
    return this.probe(() => fetch("https://api.example.com/self"));
  }
  /** A write that does not use the answer, such as a mail or a deletion. */
  write(method: string) {
    return this.fetchWithRetry(
      "https://api.example.com/x",
      { method },
      async () => "done",
    );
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

  describe("no usable answer", () => {
    const UNAVAILABLE = "Test svarer ikke lige nu. Prøv igen om lidt.";
    const PAGE = "<!DOCTYPE html><html><h1>Back soon</h1></html>";
    const page =
      (status = 200) =>
      async () =>
        new Response(PAGE, {
          status,
          headers: { "content-type": "text/html" },
        });
    const cut = (error: Error) => async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"ok":'));
            controller.error(error);
          },
        }),
      );
    const ANSWERS: [string, () => Promise<Response>][] = [
      ["a web page with status 200", page()],
      ["an empty answer", async () => new Response("")],
      ["half an answer", async () => new Response('{"ok":')],
      ["a dropped connection", cut(new TypeError("terminated"))],
      [
        "a timeout in the body",
        cut(new DOMException("This operation was aborted", "AbortError")),
      ],
      [
        "a timeout",
        () =>
          Promise.reject(
            new DOMException("This operation was aborted", "AbortError"),
          ),
      ],
      ["no connection", () => Promise.reject(new TypeError("fetch failed"))],
    ];

    it.each(ANSWERS)("%s says that the service is down", async (_, answer) => {
      fetchMock.mockImplementation(answer);
      const error = await new TestIntegration().call({}).catch((e) => e);
      expect(error).toBeInstanceOf(IntegrationError);
      expect(error.message).toBe(UNAVAILABLE);
      expect(isProviderOutage(error)).toBe(true);
    });

    it.each(ANSWERS)(
      "%s to a POST may have been a success and is not repeated",
      async (_, answer) => {
        fetchMock.mockImplementation(answer);
        const error = await new TestIntegration()
          .call({ method: "POST", body: "{}" })
          .catch((e) => e);
        expect(error.message).toBe(UNAVAILABLE);
        expect(mayHaveSucceeded(error)).toBe(true);
        expect(isDefiniteSendFailure(error)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it.each(["POST", "PUT", "DELETE"])(
      "a web page or a cut answer does not confirm a %s, and it is not repeated",
      async (method) => {
        for (const answer of [
          page(),
          cut(new DOMException("aborted", "AbortError")),
        ]) {
          fetchMock.mockReset();
          fetchMock.mockImplementation(answer);
          const error = await new TestIntegration()
            .write(method)
            .catch((e) => e);
          expect(mayHaveSucceeded(error)).toBe(true);
          expect(fetchMock).toHaveBeenCalledTimes(1);
        }
      },
    );

    it.each([200, 201, 204])(
      "an empty %i still confirms a write",
      async (status) => {
        fetchMock.mockImplementation(
          async () => new Response(null, { status }),
        );
        await expect(new TestIntegration().write("DELETE")).resolves.toBe(
          "done",
        );
      },
    );

    it("a 404 is only 'not found' in the API's own words", async () => {
      const error = () => new TestIntegration().call({}).catch((e) => e);
      fetchMock.mockImplementation(page(404));
      expect(isProviderNotFound(await error())).toBe(false);
      expect((await error()).message).toBe(UNAVAILABLE);
      fetchMock.mockImplementation(async () =>
        Response.json({ errorCode: "NOT_FOUND" }, { status: 404 }),
      );
      expect(isProviderNotFound(await error())).toBe(true);
    });

    it.each([
      ["a web page", page()],
      ["a web page with status 404", page(404)],
      ["half an answer", async () => new Response('{"ok":')],
      ["a dropped connection", cut(new TypeError("terminated"))],
    ])("%s is not a working connection", async (_, answer) => {
      fetchMock.mockImplementation(answer);
      expect(await new TestIntegration().test()).toBe("unavailable");
    });

    it("a web page after a renewed login does not confirm it", async () => {
      fetchMock.mockResolvedValueOnce(json(401)).mockImplementationOnce(page());
      const integration = new TestIntegration();
      integration.setAuthRefresh(async () => true);
      expect(await integration.test()).toBe("unavailable");
      fetchMock.mockResolvedValueOnce(json(200));
      expect(await integration.test()).toBe("active");
    });
  });

  it("retries a POST after the provider's own 429", async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ errorCode: "TOO_MANY" }, { status: 429 }),
      )
      .mockResolvedValueOnce(json(200));
    await expect(
      new TestIntegration().call({ method: "POST", body: "{}" }),
    ).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
