// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { OAuthSignupTracker } from "./OAuthSignupTracker";

const { replace, trackSignup } = vi.hoisted(() => ({
  replace: vi.fn(),
  trackSignup: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace }),
  useSearchParams: () =>
    new URLSearchParams(
      "signup=oauth&plan=team&ref=clockify-alt&statistik=1&landing=%2Fminutter-til-timer&kilde=x",
    ),
}));
vi.mock("@/lib/umami-events", () => ({ trackSignup }));
vi.mock("@/components/GoogleAds", () => ({ trackGoogleConversion: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it("tæller én gang og fjerner målingens parametre, men beholder planen", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<OAuthSignupTracker />));
  expect(trackSignup.mock.calls).toEqual([["signup_completed", "oauth"]]);
  expect(replace).toHaveBeenCalledWith("/dashboard?plan=team", {
    scroll: false,
  });
  await act(async () => root.unmount());
});
