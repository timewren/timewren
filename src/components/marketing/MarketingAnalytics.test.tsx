// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarketingAnalytics } from "./MarketingAnalytics";

const script = vi.hoisted(() => vi.fn());
vi.mock("@/lib/umami-site", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/umami-site")>();
  return {
    marketingSite: (host: string) =>
      original.marketingSite(host, { timetrack: "tt", timewren: "tw" }),
  };
});
vi.mock("next/script", () => ({
  default: (props: object) => {
    script(props);
    return null;
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/pricing" }));
const consent = vi.hoisted(() =>
  vi.fn<() => { analytics: boolean } | null>(() => ({ analytics: true })),
);
vi.mock("@/lib/consent", () => ({ readConsent: consent }));
const root = createRoot(document.createElement("div"));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  vi.stubEnv("NEXT_PUBLIC_UMAMI_COLLECT_URL", "https://stats.example/api/c");
});
afterEach(async () => {
  await act(async () => root.render(null));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  script.mockClear();
  consent.mockReturnValue({ analytics: true });
});
async function render(host: string) {
  vi.stubGlobal("location", new URL(`https://${host}/pricing`));
  await act(async () =>
    root.render(<MarketingAnalytics timewren={host === "timewren.com"} />),
  );
}
it.each([
  ["timetrack.dk", "tt"],
  ["timewren.com", "tw"],
])(
  "loads a single tracker on %s with a separate collector",
  async (host, id) => {
    await render(host);
    expect(script).toHaveBeenCalledOnce();
    expect(script).toHaveBeenCalledWith(
      expect.objectContaining({
        "data-website-id": id,
        "data-do-not-track": "true",
        "data-auto-track": "false",
      }),
    );
    const track = vi.fn();
    vi.stubGlobal("umami", { track });
    await act(async () => script.mock.calls[0][0].onReady());
    expect(track).toHaveBeenCalledOnce();
  },
);
it.each(["app.timetrack.dk", "app.timewren.com", "my.selfhost.example"])(
  "never renders a script on %s",
  async (host) => {
    await render(host);
    expect(script).not.toHaveBeenCalled();
  },
);
it("respects TimeWren DNT before loading any script", async () => {
  vi.stubGlobal("navigator", { doNotTrack: "1" });
  await render("timewren.com");
  expect(script).not.toHaveBeenCalled();
});
it("fails closed without a script URL", async () => {
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "");
  await render("timetrack.dk");
  expect(script).not.toHaveBeenCalled();
});
it.each([
  [null, 1],
  [{ analytics: false }, 0],
] as const)(
  "checks stored TimeWren choice %j before loading",
  async (choice, count) => {
    consent.mockReturnValue(choice);
    await render("timewren.com");
    expect(script).toHaveBeenCalledTimes(count);
  },
);
