// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  result: {} as Record<string, unknown>,
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { date?: string }) =>
    values?.date ? `${key} ${values.date}` : key,
  useLocale: () => "en",
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/providers/trpc-provider", () => {
  const invalidate = vi.fn();
  return {
    trpc: {
      useUtils: () => ({
        enterprise: {
          getCheckInStatus: { invalidate },
          getTimesheetWeek: { invalidate },
          getBalance: { invalidate },
        },
      }),
      enterprise: {
        getCheckInStatus: {
          useQuery: () => ({
            isLoading: false,
            data: { open: { checkedInAt: "2026-10-01T06:00:00Z" } },
          }),
        },
        checkIn: { useMutation: () => ({ mutate: vi.fn() }) },
        checkOut: {
          useMutation: (options: { onSuccess: (r: unknown) => void }) => ({
            mutate: () => options.onSuccess(mocks.result),
          }),
        },
      },
    },
  };
});

import { CheckInWidget } from "./CheckInWidget";

describe("CheckInWidget: checking out without recorded hours", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const checkOut = () => {
    act(() => root.render(<CheckInWidget />));
    act(() => host.querySelector("button")?.click());
  };

  it("asks for the hours when the check-in was too old to record", () => {
    mocks.result = {
      hours: 0,
      hoursNotRecorded: true,
      // Still 30 September in UTC, but the hours belong to 1 October in Denmark.
      checkedInAt: "2026-09-30T22:30:00Z",
    };
    checkOut();
    expect(mocks.toast.warning).toHaveBeenCalledTimes(1);
    // The day is only in this message, so it stays until it is closed.
    expect(mocks.toast.warning).toHaveBeenCalledWith(
      expect.stringMatching(/^hoursNotRecorded (1 October|October 1,) 2026$/),
      { duration: Infinity, closeButton: true },
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("says that a check-in of under a minute is cancelled", () => {
    mocks.result = { hours: 0, hoursNotRecorded: false };
    checkOut();
    expect(mocks.toast.success).toHaveBeenCalledWith("cancelled");
    expect(mocks.toast.warning).not.toHaveBeenCalled();
  });
});
