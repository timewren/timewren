import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import {
  shouldDropLinkScannerEvent,
  shouldDropViewTransitionAbort,
} from "@/lib/utils/sentry-filter";

const exception = (type: string, value: string): Event => ({
  exception: { values: [{ type, value }] },
});

describe("shouldDropViewTransitionAbort (TIMETRACK-2E)", () => {
  it.each([
    "Transition was aborted because of invalid state. Document hidden",
    "Transition was aborted because of invalid state",
    "Skipping view transition because viewport size changed.",
    "View transition was skipped because document visibility state is hidden.",
  ])("dropper InvalidStateError: %s", (message) => {
    expect(
      shouldDropViewTransitionAbort(exception("InvalidStateError", message)),
    ).toBe(true);
  });

  it("beholder andre InvalidStateErrors", () => {
    expect(
      shouldDropViewTransitionAbort(
        exception(
          "InvalidStateError",
          "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.",
        ),
      ),
    ).toBe(false);
  });

  it("beholder samme tekst, hvis typen ikke er InvalidStateError", () => {
    expect(
      shouldDropViewTransitionAbort(
        exception(
          "Error",
          "Transition was aborted because of invalid state. Document hidden",
        ),
      ),
    ).toBe(false);
  });
});

describe("shouldDropLinkScannerEvent (TIMETRACK-21)", () => {
  it("dropper Outlook Safe Links-scannerens promise-afvisning", () => {
    expect(
      shouldDropLinkScannerEvent(
        exception(
          "UnhandledRejection",
          "Non-Error promise rejection captured with value: Object Not Found Matching Id:5, MethodName:update, ParamCount:4",
        ),
      ),
    ).toBe(true);
  });

  it("beholder egne 'not found'-fejl", () => {
    expect(
      shouldDropLinkScannerEvent(
        exception("Error", "Object not found: task 5"),
      ),
    ).toBe(false);
  });
});
