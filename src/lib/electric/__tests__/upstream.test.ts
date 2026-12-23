import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchShapeUpstream } from "../upstream";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchShapeUpstream", () => {
  it("et hængende Electric giver 504 med Retry-After efter tidsgrænsen", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("timeout", "TimeoutError")),
          );
        }),
    );
    const result = await fetchShapeUpstream(
      "https://electric.example.test/v1/shape",
      new AbortController().signal,
      "test",
      20,
    );
    expect(result.failed?.status).toBe(504);
    expect(result.failed?.headers.get("retry-after")).toBe("5");
  });

  it("Electrics eget svar sendes videre uændret", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", { status: 409 }),
    );
    const result = await fetchShapeUpstream(
      "https://electric.example.test/v1/shape",
      new AbortController().signal,
      "test",
    );
    expect(result.upstream?.status).toBe(409);
  });
});
