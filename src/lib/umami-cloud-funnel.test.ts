// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  markTrialEndingSeen,
  portalChanges,
  portalReturnChanges,
  readPortal,
  rememberCheckout,
  rememberPortal,
  takeCheckout,
} from "./billing/timewren-funnel";
import { funnelEventData, trackCloudFunnel } from "./umami-events";

// Cloud-tragten (docs/telemetry.md): checkout_started, checkout_completed,
// trial_ending_seen, plan_changed og subscription_cancelled. Kun faste
// tokens (plan, interval, dage), aldrig persondata eller fritekst.

vi.mock("./umami-site", () => ({
  marketingSite: (host: string) =>
    host === "timewren.com" ? "tw" : host === "timetrack.dk" ? "tt" : undefined,
}));

function captureFetch() {
  const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => ({}));
  vi.stubGlobal("fetch", fetchMock);
  return () =>
    fetchMock.mock.calls.map(
      ([url, init]) =>
        [String(url), JSON.parse(String(init?.body))] as [
          string,
          { payload: Record<string, unknown> },
        ],
    );
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("trackCloudFunnel", () => {
  it("sender plan og interval med fast sti, uden referrer eller cookies", () => {
    vi.stubGlobal(
      "location",
      new URL(
        "https://timewren.com/dashboard/settings/subscription?org=org_secret&success=true",
      ),
    );
    const sent = captureFetch();
    trackCloudFunnel("checkout_started", { plan: "team", interval: "year" });
    const [[url, body]] = sent();
    expect(url).toBe("https://stats.example/api/send");
    expect(body.payload).toEqual({
      website: "tw",
      hostname: "timewren.com",
      url: "/dashboard/settings/subscription",
      name: "checkout_started",
      data: { plan: "team", interval: "year" },
    });
    expect(JSON.stringify(body)).not.toMatch(/org_secret|success/);
  });

  it("dropper alt, der ikke er en kendt plan, et interval eller et antal dage", () => {
    expect(
      funnelEventData({
        plan: "kunde@example.dk",
        interval: "weekly",
        days_left: 3.5,
      }),
    ).toEqual({});
    expect(
      funnelEventData({ plan: "solo", interval: "month", days_left: 3 }),
    ).toEqual({ plan: "solo", interval: "month", days_left: 3 });
    // Ekstra felter slipper aldrig igennem, heller ikke uden typetjek.
    expect(funnelEventData({ plan: "solo", email: "a@b.dk" } as never)).toEqual(
      { plan: "solo" },
    );
  });

  it("sender intet på andre hosts eller ved fravalgt statistik", () => {
    const sent = captureFetch();
    vi.stubGlobal("location", new URL("https://example.com/dashboard"));
    trackCloudFunnel("plan_changed", { plan: "solo" });
    vi.stubGlobal("location", new URL("https://timewren.com/dashboard"));
    localStorage.setItem("umami.disabled", "1");
    trackCloudFunnel("plan_changed", { plan: "solo" });
    expect(sent()).toEqual([]);
  });
});

describe("tragt-tilstand mellem appen og Stripe", () => {
  it("checkout_completed kan kun tages én gang (success-siden, ikke webhooken)", () => {
    rememberCheckout({ plan: "solo", interval: "month" });
    expect(takeCheckout()).toEqual({ plan: "solo", interval: "month" });
    expect(takeCheckout()).toBeNull();
  });

  it("portalens ændringer: opsigelse vinder over planskift", () => {
    const before = {
      plan: "solo",
      interval: "month" as const,
      cancelAtPeriodEnd: false,
      live: true,
    };
    expect(portalChanges(before, { ...before })).toEqual([]);
    expect(portalChanges(before, { ...before, plan: "team" })).toEqual([
      { event: "plan_changed", plan: "team", interval: "month" },
    ]);
    expect(portalChanges(before, { ...before, interval: "year" })).toEqual([
      { event: "plan_changed", plan: "solo", interval: "year" },
    ]);
    expect(
      portalChanges(before, {
        ...before,
        plan: "team",
        cancelAtPeriodEnd: true,
      }),
    ).toEqual([
      { event: "subscription_cancelled", plan: "solo", interval: "month" },
    ]);
    expect(portalChanges(before, { ...before, live: false })).toEqual([
      { event: "subscription_cancelled", plan: "solo", interval: "month" },
    ]);
    // Genoptagelse er ikke en opsigelse.
    expect(
      portalChanges({ ...before, cancelAtPeriodEnd: true }, before),
    ).toEqual([]);
  });

  it("portalens førtilstand gælder kun samme organisation og kun portalens retur", () => {
    const before = {
      plan: "solo",
      interval: "month" as const,
      cancelAtPeriodEnd: false,
      live: true,
      org: "org_a",
      at: Date.now(),
    };
    // Uændret retur fra Solo i A, og så Gratis i B: ingen opsigelse.
    const freeInB = {
      plan: "free",
      interval: "month" as const,
      cancelAtPeriodEnd: false,
      live: false,
      org: "org_b",
    };
    expect(portalReturnChanges(before, freeInB, { returned: true })).toEqual(
      [],
    );
    // Samme organisation, men ikke portalens retur (fx et senere besøg).
    const cancelledInA = { ...freeInB, org: "org_a" };
    expect(
      portalReturnChanges(before, cancelledInA, { returned: false }),
    ).toEqual([]);
    // Portalens retur i samme organisation: opsigelsen tælles.
    expect(
      portalReturnChanges(before, cancelledInA, { returned: true }),
    ).toEqual([
      { event: "subscription_cancelled", plan: "solo", interval: "month" },
    ]);
    expect(portalReturnChanges(null, cancelledInA, { returned: true })).toEqual(
      [],
    );
  });

  it("en gammel portalsession tæller ikke", () => {
    rememberPortal({
      plan: "solo",
      interval: "month",
      cancelAtPeriodEnd: false,
      live: true,
      org: "org_a",
    });
    expect(readPortal()).not.toBeNull();
    expect(readPortal(Date.now() + 31 * 60_000)).toBeNull();
    expect(readPortal()).toBeNull();
  });

  it("trial_ending_seen: én gang pr. resterende dag", () => {
    const track = vi.fn();
    expect(markTrialEndingSeen(3, "team", track)).toBe(true);
    expect(markTrialEndingSeen(3, "team", track)).toBe(false);
    expect(markTrialEndingSeen(2, "team", track)).toBe(true);
    expect(track.mock.calls).toEqual([
      ["trial_ending_seen", { plan: "team", days_left: 3 }],
      ["trial_ending_seen", { plan: "team", days_left: 2 }],
    ]);
  });
});
