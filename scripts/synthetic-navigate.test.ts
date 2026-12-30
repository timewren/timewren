import type { Page, Request } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigate } from "../tests/synthetic/navigate";

const timeout = () => {
  const err = new Error("page.goto: Timeout 45000ms exceeded.");
  err.name = "TimeoutError";
  return err;
};

type Attempt = { requestFailed?: string; error?: Error };

/** A page whose navigations go as described, one entry for each attempt. */
function fakePage(...attempts: Attempt[]) {
  const listeners = new Set<(request: Request) => void>();
  const run = vi.fn(async () => {
    const { requestFailed, error } = attempts.shift() ?? {};
    if (requestFailed) {
      const request = { failure: () => ({ errorText: requestFailed }) };
      for (const listener of listeners) listener(request as Request);
    }
    if (error) throw error;
  });
  const page = {
    goto: run,
    reload: run,
    waitForTimeout: async () => {},
    on: (_event: string, listener: (request: Request) => void) =>
      listeners.add(listener),
    off: (_event: string, listener: (request: Request) => void) =>
      listeners.delete(listener),
  };
  return { page: page as unknown as Page, run, listeners };
}

const changed = "net::ERR_NETWORK_CHANGED";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("synthetic check navigation", () => {
  it.each([
    ["goto", "https://app.example.test/"],
    ["reload", undefined],
  ])("retries %s when a network change ends as a timeout", async (_n, url) => {
    const { page, run, listeners } = fakePage({
      requestFailed: changed,
      error: timeout(),
    });
    await navigate(page, url);
    expect(run).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it("retries when the navigation itself throws the network error", async () => {
    const { page, run } = fakePage({
      error: new Error(`page.goto: ${changed} at https://app.example.test/`),
    });
    await navigate(page);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not retry a timeout without a network change", async () => {
    const error = timeout();
    const { page, run, listeners } = fakePage({
      requestFailed: "net::ERR_ABORTED",
      error,
    });
    await expect(navigate(page)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it("does not retry another error after a network change", async () => {
    const error = new Error("page.goto: Target page has been closed");
    const { page, run } = fakePage({ requestFailed: changed, error });
    await expect(navigate(page)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("retries only once", async () => {
    const second = timeout();
    const { page, run } = fakePage(
      { requestFailed: changed, error: timeout() },
      { requestFailed: changed, error: second },
    );
    await expect(navigate(page)).rejects.toBe(second);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
