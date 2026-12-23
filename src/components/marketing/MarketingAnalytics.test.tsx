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
const container = document.createElement("div");
const root = createRoot(container);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let pref = "";
  vi.spyOn(document, "cookie", "get").mockImplementation(() => pref);
  vi.spyOn(document, "cookie", "set").mockImplementation((value) => {
    pref = value.split(";")[0];
  });
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  vi.stubEnv("NEXT_PUBLIC_UMAMI_COLLECT_URL", "https://stats.example/api/c");
});
afterEach(async () => {
  await act(async () => root.render(null));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  script.mockClear();
});
async function render(host: string) {
  vi.stubGlobal("location", new URL(`https://${host}/pricing`));
  await act(async () => root.render(<MarketingAnalytics />));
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
it.each(["timetrack.dk", "timewren.com"])(
  "does not load the tracker on %s after a saved statistics refusal",
  async (host) => {
    localStorage.setItem(
      "timetrack_cookie_consent",
      JSON.stringify({ analytics: false, marketing: true }),
    );
    await render(host);
    expect(script).not.toHaveBeenCalled();
    expect(container.querySelector("input")?.checked).toBe(false);
  },
);
it("disables page events with the site switch without changing Ads consent", async () => {
  localStorage.setItem(
    "timetrack_cookie_consent",
    JSON.stringify({ marketing: true }),
  );
  await render("timetrack.dk");
  expect(script).toHaveBeenCalledOnce();
  const track = vi.fn();
  vi.stubGlobal("umami", { track });
  await act(async () => script.mock.calls[0][0].onReady());
  expect(track).toHaveBeenCalledOnce();
  const checkbox = container.querySelector("input");
  expect(checkbox?.checked).toBe(true);
  await act(async () => checkbox?.click());
  expect(checkbox?.checked).toBe(false);
  expect(document.cookie).toBe("tt_statistics=off");
  expect(localStorage.getItem("timetrack_cookie_consent")).toBe(
    JSON.stringify({ marketing: true }),
  );
  const link = document.createElement("a");
  link.href = "https://timetrack.dk/register";
  link.onclick = (event) => event.preventDefault();
  document.body.append(link);
  link.click();
  link.remove();
  expect(track).toHaveBeenCalledOnce();
});
it("respects Global Privacy Control", async () => {
  vi.stubGlobal("navigator", { globalPrivacyControl: true });
  await render("timetrack.dk");
  expect(script).not.toHaveBeenCalled();
});
