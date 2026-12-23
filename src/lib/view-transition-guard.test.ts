import { afterEach, describe, expect, it, vi } from "vitest";
import { installViewTransitionGuard } from "./view-transition-guard";

const abort = () =>
  Object.assign(
    new Error(
      "Transition was aborted because of invalid state. Document hidden",
    ),
    { name: "InvalidStateError" },
  );

/** A fake document whose startViewTransition behaves like Chrome when the tab hides mid-transition. */
function fakeDocument(visibilityState: "visible" | "hidden") {
  const skipTransition = vi.fn();
  // One error object per promise, so a test can tell which one leaked.
  const errors = {
    ready: abort(),
    updateCallbackDone: abort(),
    finished: abort(),
  };
  const startViewTransition = vi.fn((_arg?: unknown) => {
    const transition = {
      ready: Promise.reject(errors.ready),
      updateCallbackDone: Promise.reject(errors.updateCallbackDone),
      finished: Promise.reject(errors.finished),
      types: new Set<string>(),
      skipTransition,
    };
    return transition as unknown as ViewTransition;
  });
  const doc = { visibilityState, startViewTransition } as unknown as Document;
  return { doc, startViewTransition, skipTransition, errors };
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  unhandled.length = 0;
});

/** What React 19 does with the transition (react-dom startViewTransition). */
function useLikeReact(transition: ViewTransition) {
  const readyErrors: unknown[] = [];
  void transition.ready.then(
    () => {},
    (error) => readyErrors.push(error),
  );
  // Like React: no catch on the derived promise.
  void transition.finished.finally(() => {});
  return readyErrors;
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("installViewTransitionGuard (TIMETRACK-2E)", () => {
  it("without the guard, React's finished.finally() leaks an unhandled rejection", async () => {
    process.on("unhandledRejection", onUnhandled);
    const { doc, errors } = fakeDocument("visible");
    useLikeReact(doc.startViewTransition(() => {}));
    await flush();
    // The rejection from React's finished.finally() chain, identified by
    // its error object, not just any of the three promises.
    expect(unhandled).toContain(errors.finished);
  });

  it("with the guard, an aborted transition leaves no unhandled rejection", async () => {
    process.on("unhandledRejection", onUnhandled);
    const { doc } = fakeDocument("visible");
    installViewTransitionGuard(doc);
    const readyErrors = useLikeReact(doc.startViewTransition(() => {}));
    await flush();
    expect(unhandled).toEqual([]);
    // React still learns that the transition did not run, so it applies
    // the update without animation.
    expect(readyErrors).toHaveLength(1);
  });

  it("skips the animation when the tab is hidden", () => {
    const { doc, skipTransition, startViewTransition } = fakeDocument("hidden");
    installViewTransitionGuard(doc);
    const update = () => {};
    const transition = doc.startViewTransition(update);
    transition.ready.catch(() => {});
    expect(startViewTransition).toHaveBeenCalledWith(update);
    expect(skipTransition).toHaveBeenCalledOnce();
  });

  it("keeps the animation when the tab is visible", () => {
    const { doc, skipTransition } = fakeDocument("visible");
    installViewTransitionGuard(doc);
    doc.startViewTransition(() => {});
    expect(skipTransition).not.toHaveBeenCalled();
  });

  it("installs once and ignores browsers without the API", () => {
    const { doc, startViewTransition } = fakeDocument("visible");
    installViewTransitionGuard(doc);
    const guarded = doc.startViewTransition;
    installViewTransitionGuard(doc);
    expect(doc.startViewTransition).toBe(guarded);
    doc.startViewTransition(() => {});
    expect(startViewTransition).toHaveBeenCalledOnce();

    const bare = {} as Document;
    expect(() => installViewTransitionGuard(bare)).not.toThrow();
  });
});
