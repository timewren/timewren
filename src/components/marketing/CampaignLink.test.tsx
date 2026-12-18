// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CampaignLink } from "./CampaignLink";

afterEach(() => vi.unstubAllGlobals());

it.each(["gclid", "gbraid", "wbraid"])(
  "forwards %s and UTMs across pricing and signup without accepting a plan override",
  (key) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const el = document.createElement("div");
    function follow(from: string, href: string) {
      vi.stubGlobal("location", new URL(from));
      const root = createRoot(el);
      act(() => {
        root.render(<CampaignLink href={href}>Prøv gratis</CampaignLink>);
      });
      const result = new URL(
        el.querySelector("a")?.getAttribute("href") ?? "",
        from,
      );
      act(() => root.unmount());
      return result;
    }
    const pricing = follow(
      `https://timetrack.dk/lp/klippekort?${key}=abc&utm_source=google&utm_medium=cpc&utm_campaign=Klip%20DK&utm_term=timer&utm_content=A&plan=team&ref=bad&secret=hide`,
      "/pricing",
    );
    const signup = follow(
      pricing.href,
      "https://app.timetrack.dk/register?plan=solo&ref=lp-klippekort",
    );
    expect(signup.origin).toBe("https://app.timetrack.dk");
    expect(Object.fromEntries(signup.searchParams)).toEqual({
      [key]: "abc",
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: "Klip DK",
      utm_term: "timer",
      utm_content: "A",
      plan: "solo",
      ref: "lp-klippekort",
    });
  },
);
