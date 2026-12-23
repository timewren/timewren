import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Degraded HTTP Operation" på GET /api/shapes/ext/timer (okt-dec 2026):
 * extensionens long-poll blev logget som fejl og besvaret med 502, hver gang
 * extensionen selv lukkede det, og hver runde slog tokenet op i Postgres.
 */

const mocks = vi.hoisted(() => ({ findFirst: vi.fn() }));

vi.mock("@/lib/db", () => ({
  db: {
    query: { extensionTokens: { findFirst: mocks.findFirst } },
    // Ruten registrerer brug af tokenet efter et godkendt svar (#1303).
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  },
}));

const { GET } = await import("../route");

function request(signal?: AbortSignal) {
  return GET(
    new NextRequest("http://localhost/api/shapes/ext/timer?offset=-1", {
      headers: { "x-extension-token": "tok-1" },
      signal,
    }),
  );
}

describe("GET /api/shapes/ext/timer", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.findFirst.mockReset();
    vi.stubEnv("ELECTRIC_URL", "https://electric.example.test");
    vi.stubEnv("ELECTRIC_SECRET", "s3cr3t");
    mocks.findFirst.mockResolvedValue({ userId: "user-1" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("en lukket long-poll fra extensionen er ikke en fejl: 499 og ingen fejllog", async () => {
    const abort = new AbortController();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const pending = request(abort.signal);
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    abort.abort();
    const res = await pending;
    expect(res.status).toBe(499);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("et utilgængeligt Electric er stadig 502 med fejllog", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("ECONNREFUSED"),
    );
    const res = await request();
    expect(res.status).toBe(502);
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it("et token tilbagekaldt efter et godkendt long-poll åbner ikke det næste", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("[]", {
          status: 200,
          headers: { "electric-handle": "h1", "electric-offset": "0_0" },
        }),
    );
    const first = await request();
    expect(first.status).toBe(200);
    const upstream = new URL(
      String(vi.mocked(globalThis.fetch).mock.calls[0][0]),
    );
    expect(upstream.searchParams.get("params[1]")).toBe("user-1");
    // Tilbagekaldt (eller udløbet) lige efter: næste runde slår op igen
    mocks.findFirst.mockResolvedValue(undefined);
    expect((await request()).status).toBe(401);
    expect(mocks.findFirst).toHaveBeenCalledTimes(2);
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it("et ukendt eller tilbagekaldt token giver 401 hver gang", async () => {
    mocks.findFirst.mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect((await request()).status).toBe(401);
    expect((await request()).status).toBe(401);
    expect(mocks.findFirst).toHaveBeenCalledTimes(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
