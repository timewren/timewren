import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ cancel: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/alunta", async (importActual) => ({
  AluntaApiError: (await importActual<typeof import("@/lib/alunta")>())
    .AluntaApiError,
  alunta: { subscriptions: api },
}));

import { AluntaApiError } from "@/lib/alunta";
import { cancelUnlessEnding, hasEnded, runsUntil } from "../alunta-ending";

const now = new Date("2026-12-26T12:00:00Z");
const future = "2027-01-15T22:59:59.999999Z";
const past = "2026-12-20T22:59:59Z";

describe("runsUntil / hasEnded", () => {
  it.each([
    ["under_cancellation", future, true, false],
    ["under_cancellation", past, false, true],
    ["under_cancellation", null, false, false],
    ["cancelled", past, false, true],
    ["cancelled", null, false, true],
    ["active", null, false, false],
    ["past_due", future, false, false],
  ])("%s med end_date %s", (status, end_date, runs, ended) => {
    expect(runsUntil({ status, end_date }, now) !== null).toBe(runs);
    expect(hasEnded({ status, end_date }, now)).toBe(ended);
  });
});

describe("cancelUnlessEnding", () => {
  beforeEach(() => vi.resetAllMocks());

  it("godtager 422, når abonnementet allerede er opsagt", async () => {
    api.cancel.mockRejectedValue(new AluntaApiError(422, "Alunta API 422"));
    api.get.mockResolvedValue({
      data: { status: "under_cancellation", end_date: future },
    });
    await expect(cancelUnlessEnding("s")).resolves.toMatchObject({
      end_date: future,
    });
  });

  it("kaster 422, når abonnementet stadig fornyes", async () => {
    api.cancel.mockRejectedValue(new AluntaApiError(422, "Alunta API 422"));
    api.get.mockResolvedValue({ data: { status: "active", end_date: null } });
    await expect(cancelUnlessEnding("s")).rejects.toThrow("422");
  });

  it("kaster andre fejl uden opslag", async () => {
    api.cancel.mockRejectedValue(new AluntaApiError(500, "Alunta API 500"));
    await expect(cancelUnlessEnding("s")).rejects.toThrow("500");
    expect(api.get).not.toHaveBeenCalled();
  });
});
