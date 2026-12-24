import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "a".repeat(64);
  process.env.DINERO_CLIENT_ID ??= "client";
  process.env.DINERO_CLIENT_SECRET ??= "secret";
});

vi.mock("@/lib/db", () => ({ db: {}, withReservedConnection: vi.fn() }));

import { INTEGRATION_REQUEST_TIMEOUT_MS } from "@/lib/integrations/base";
import {
  DineroUnavailableError,
  refreshDineroAccessToken,
} from "@/lib/integrations/dinero-oauth";
import { encrypt } from "@/lib/utils/encryption";

describe("refreshDineroAccessToken: a 200 that cannot be read", () => {
  const log = vi.fn();
  beforeEach(() => {
    log.mockClear();
    vi.spyOn(console, "error").mockImplementation(log);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is an outage when the body never ends", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_url: string, init?: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                init?.signal?.addEventListener("abort", () =>
                  controller.error(new DOMException("aborted", "AbortError")),
                );
              },
            }),
          ),
      ),
    );

    let outcome: unknown = "still waiting";
    refreshDineroAccessToken(encrypt("refresh")).catch((error) => {
      outcome = error;
    });
    await vi.advanceTimersByTimeAsync(INTEGRATION_REQUEST_TIMEOUT_MS);

    expect(outcome).toBeInstanceOf(DineroUnavailableError);
  });

  it("is an outage when the body is not JSON, and the body is not logged", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("secret-token")),
    );

    await expect(
      refreshDineroAccessToken(encrypt("refresh")),
    ).rejects.toBeInstanceOf(DineroUnavailableError);
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls.flat().map(String).join(" ")).not.toContain("secret");
  });
});
