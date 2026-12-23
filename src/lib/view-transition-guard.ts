// Guards document.startViewTransition, which React calls for <ViewTransition>
// (#1360). Sentry TIMETRACK-2E: "InvalidStateError: Transition was aborted
// because of invalid state. Document hidden" — a deferred timer update or a
// calendar transition committed while the tab was in the background.
//
// React handles the rejected `ready` promise itself, but it chains
// `transition.finished.finally(…)` without a catch, so a rejected `finished`
// surfaces as an unhandled rejection. The guard:
//   - skips the animation when the tab is not visible (the DOM update still
//     runs, the browser just doesn't animate it), and
//   - hands React a transition whose `finished` never rejects, and marks
//     `ready` and `updateCallbackDone` as handled.
// A failed update callback still reaches React through `ready`, so real bugs
// in a render are not hidden.

type StartViewTransition = (arg?: unknown) => ViewTransition | null | undefined;

const GUARDED = Symbol.for("timetrack.viewTransitionGuard");

const ignore = () => {};

function settle(promise: Promise<unknown> | undefined): Promise<void> {
  return promise ? promise.then(ignore, ignore) : Promise.resolve();
}

/** Wraps one transition: same object for React, `finished` never rejects. */
export function guardViewTransition(
  transition: ViewTransition,
  doc: Pick<Document, "visibilityState">,
): ViewTransition {
  transition.ready?.catch(ignore);
  transition.updateCallbackDone?.catch(ignore);
  const finished = settle(transition.finished);
  if (doc.visibilityState !== "visible") {
    transition.skipTransition?.();
  }
  return new Proxy(transition, {
    get(target, prop) {
      if (prop === "finished") return finished;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Installs the guard once; a no-op in browsers without the API. */
export function installViewTransitionGuard(
  doc: Document | undefined = globalThis.document,
): void {
  if (!doc) return;
  // Own view of the method: the DOM type never returns null, older engines
  // and the tests' fakes might.
  const target = doc as unknown as {
    startViewTransition?: StartViewTransition;
    visibilityState: DocumentVisibilityState;
    [GUARDED]?: true;
  };
  const original = target.startViewTransition;
  if (typeof original !== "function" || target[GUARDED]) return;
  target[GUARDED] = true;
  target.startViewTransition = function guardedStartViewTransition(arg) {
    const transition = original.call(target, arg);
    return transition ? guardViewTransition(transition, target) : transition;
  };
}
