import { describe, expect, it, vi } from "vitest";

const captureFeedback = vi.fn();
vi.mock("@sentry/nextjs", () => ({ captureFeedback }));

const { trackBugReport } = await import("../track-bug-report");

describe("trackBugReport", () => {
  it("sender kun rapportnummeret til fejlsporingen", async () => {
    await trackBugReport("1a2b3c4d-0000-4000-8000-000000000001");

    expect(captureFeedback).toHaveBeenCalledExactlyOnceWith({
      message: "Feedback 1a2b3c4d",
    });
  });
});
