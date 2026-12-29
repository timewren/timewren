// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

function Probe({
  useRelease,
}: {
  useRelease: typeof import("./useLatestDesktopRelease").useLatestDesktopRelease;
}) {
  const state = useRelease();
  return (
    <span>
      {[state.loaded, state.version, state.winUrl, state.macUrl].join("|")}
    </span>
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
});

it.each(["", "example/releases"])(
  "only queries a configured TimeWren repository (%s)",
  async (repo) => {
    vi.stubEnv("NEXT_PUBLIC_BRAND", "timewren");
    vi.stubEnv("NEXT_PUBLIC_DESKTOP_RELEASES_REPO", repo);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ version: "1.0.0", winUrl: "win", macUrl: null }),
    });
    vi.stubGlobal("fetch", fetchSpy);
    const { useLatestDesktopRelease } = await import(
      "./useLatestDesktopRelease"
    );
    const element = document.createElement("div");
    const root = createRoot(element);
    try {
      await act(async () =>
        root.render(<Probe useRelease={useLatestDesktopRelease} />),
      );
      if (repo) {
        expect(element.textContent).toBe("true|1.0.0|win|");
        // Kun vores egen server, aldrig GitHub fra browseren
        expect(fetchSpy.mock.calls).toEqual([["/api/desktop/latest-release"]]);
      } else {
        expect(element.textContent).toBe("true|||");
        expect(fetchSpy).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it.each([
  ["an error status", async () => ({ ok: false })],
  ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
])("is loaded without downloads on %s", async (_name, answer) => {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP_RELEASES_REPO", "example/releases");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(answer));
  const { useLatestDesktopRelease } = await import("./useLatestDesktopRelease");
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(<Probe useRelease={useLatestDesktopRelease} />),
    );
    expect(element.textContent).toBe("true|||");
  } finally {
    await act(async () => root.unmount());
  }
});
